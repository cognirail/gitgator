#!/usr/bin/perl
# =============================================================================
# push-scan.pl —— gitGator 的推送内容扫描器：本次新增的对象里出现敏感关键字或密钥格式就拦下。
#
# 两种模式
#   服务端（网关 pre-receive 调用，判决以此为准）：
#     push-scan.pl --server <policy 目录> <curl> <网关令牌头文件> <owner/repo> <ls-remote 快照文件> <上游 URL>
#     stdin 是 receive 三字段 <old> <new> <ref>；目的地已有的提交从快照取，不再问一次 GitHub。
#     不认行内 push-scan:allow、不认任何 GITGATOR_* 环境变量，例外只来自 policy/allow。
#   客户端（可选，挂在 pre-push hook 里提前报错）：push-scan.pl <remote 名> <remote URL>，stdin 同 git pre-push。
#     规则目录 GITGATOR_POLICY_DIR，默认 ~/.config/gitgator；
#     目的地是 gitGator 网关（file:///Users/gitgator/repos/）不扫：网关服务端用同一份规则判。
#   只查可见性（gitgator-serve visibility 调用）：push-scan.pl --visibility <curl> <网关令牌头文件> <owner/repo>
#     stdout 输出 private | public | unknown，与推送时用的是同一个判断。
# 扫什么 本次 push 新增的全部对象的原始内容：提交（说明 + 作者/提交者）、树（文件名）、
#        blob（文件内容，二进制与 -diff 文件同样读）、附注 tag；外加 ref 名。
#        目的地已有的对象不扫；文件内容与文件名只报目的地旧版本（边界提交上同路径的 blob / tree）里没有的行。
#        改名、新路径、新仓、问不到目的地时没有旧版本，整份扫。提交说明、作者、附注 tag 始终整份扫。
#        Git LFS 指针文件：读本地 lfs/objects 里的真实内容整份扫，读不到就拦。
# 规则   密钥格式：内置（下方 SECRETS），所有目的地都查。
#        关键字：规则目录的 keywords，一行一个，大小写不敏感，默认按子串命中；写成 word:<词> 只按整词命中（word: 后为空即格式错误）。# 开头为注释。
#        私有仓豁免：GitHub API GET /repos/<owner>/<repo> 明确返回 "private": true 才算私有，只豁免关键字，不豁免密钥格式。
# 放行   规则目录的 allow：一行 <仓> <路径通配> <规则通配>，只放过该仓这些路径的文件内容。
#        客户端模式另认：文件内容里写了 push-scan:allow 的行不判；GITGATOR_SCAN_ALLOW=<规则>[,<规则>] 只放过点名的规则。
# 退出   0 放行 · 1 拦截。脚本自身任何错误（配置读不到、git 失败）一律 1：fail-closed。
# 依赖   perl 5（macOS 自带）· git · ssh。测试：bash test/push-scan.test.sh
# =============================================================================
use strict;
use warnings;
use File::Temp qw(tempfile);
BEGIN { my $d = __FILE__ =~ m{^(.*)/} ? $1 : q{.}; require(($d =~ m{^/} ? $d : "./$d") . '/i18n.pl') }    # msg：文案在 i18n/<lang>

# 可见性：GitHub API GET /repos/<owner>/<repo> 读 private 字段。只有明确 "private": true 才算私有。
# 非 200、超时、解析不出 → 隔 1、2、4 秒重试，仍失败返回 unknown（调用方按公开处理）。不缓存：每次推送现查。
# 带令牌头文件时以 -H @文件 传（令牌不进 argv）；不带即匿名，私有仓拿不到 200 → unknown → 按公开扫。
sub github_visibility {
  my ($curl, $hdr, $owner, $repo) = @_;
  require JSON::PP;
  my @auth = defined $hdr ? ('-H', "\@$hdr") : ();
  for my $wait (0, 1, 2, 4) {
    sleep $wait;
    open(my $fh, '-|', $curl, '-s', '--max-time', '8', @auth, '-H', 'Accept: application/vnd.github+json',
      '-w', "\n%{http_code}", "https://api.github.com/repos/$owner/$repo") or next;
    my $out = do { local $/; <$fh> } // '';
    close($fh) or next;
    next unless $out =~ /\A(.*)\n200\z/s;
    my $j = eval { local $SIG{__DIE__}; JSON::PP::decode_json($1) };
    return $j->{private} ? 'private' : 'public' if ref $j eq 'HASH' && JSON::PP::is_bool($j->{private});
  }
  return 'unknown';
}
# 拼进 API URL 前的校验：owner 只认 [A-Za-z0-9-]，仓名只认 [A-Za-z0-9._-] 且不能以 . 开头（含 . 与 ..）
# 客户端从 URL 取：传输后缀 .git 只在这道边界去一次；服务端（--server / --visibility）收的是 gitgator-serve 规范化好的 slug，原样用、不再剥
my $SLUG_RE = qr{^([A-Za-z0-9-]+)/((?!\.)[A-Za-z0-9._-]+?)(?:\.git)?$};
my $SRV_SLUG_RE = qr{^([a-z0-9-]{1,39})/((?!\.)[a-z0-9._-]{1,100})$};
if (($ARGV[0] // q{}) eq q{--visibility}) {
  my (undef, $curl, $hdr, $slug) = @ARGV;
  die msg(q{scan.usage_visibility}) . "\n" unless defined $slug && $slug =~ $SRV_SLUG_RE;
  print github_visibility($curl, $hdr, $1, $2), "\n";
  exit 0;
}

my ($server, $srv_dir, $srv_curl, $srv_hdr, $srv_slug, $srv_snapshot);
(undef, $srv_dir, $srv_curl, $srv_hdr, $srv_slug, $srv_snapshot) = splice(@ARGV, 0, 6) if ($ARGV[0] // q{}) eq q{--server};
$server = defined $srv_slug;
die msg(q{scan.bad_slug}) . "\n" if $server && $srv_slug !~ $SRV_SLUG_RE;
my ($remote_name, $remote_url) = $server ? (q{origin}, $ARGV[0]) : @ARGV;
$remote_name //= q{origin};
$remote_url  //= q{};
die msg(q{scan.server_args}) . "\n" if defined $srv_dir && !($server && $remote_url ne q{});
# 推往 gitGator 网关：判决在网关服务端做（它按 GitHub 实际可见性判），客户端不按网关路径误判
exit 0 if !$server && $remote_url =~ m{^file:///Users/gitgator/repos/};
# 先读完 stdin 的 ref 列表：后面的 ssh -G 等子进程会继承 stdin，不能让它们吃掉
my @ref_lines = <STDIN>;
@ref_lines = map { my ($o, $n, $r) = split q{ }; die msg(q{scan.bad_input}) . "\n" unless defined $r && $o =~ /^[0-9a-f]{40,64}$/ && $n =~ /^[0-9a-f]{40,64}$/; "$r $n $r $o\n" } @ref_lines if $server;
open(STDIN, '<', '/dev/null') or die msg(q{scan.stdin_redirect}, $!) . "\n";

my %SECRETS = (
  'secret:private-key' => qr/-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  'secret:anthropic'   => qr/sk-ant-[A-Za-z0-9_-]{20,}/,
  'secret:openai'      => qr/sk-(?:proj-)?[A-Za-z0-9]{32,}/,
  'secret:github'      => qr/(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{60,})/,
  'secret:aws'         => qr/AKIA[0-9A-Z]{16}/,
  'secret:slack'       => qr/xox[abprs]-[A-Za-z0-9-]{10,}/,
  'secret:google'      => qr/AIza[0-9A-Za-z_-]{35}/,
);
my $MAX_REPORT = 40;
my $ZERO       = qr/^0+$/;

sub fail { print STDERR "\n[push-scan] " . msg(q{scan.blocked}, $_[0]) . "\n\n"; exit 1 }
$SIG{__DIE__} = sub { fail(msg(q{scan.error}, $_[0])) };

# git_lines([{ stdin => 文件 }], 参数…)：跑 git 收集输出行；失败即 die（→ 拦截）
sub git_lines {
  my $opt  = ref $_[0] ? shift : {};
  my @args = @_;
  open(my $saved, '<&', \*STDIN) or die msg(q{scan.stdin_save}, $!) . "\n";
  open(STDIN, '<', $opt->{stdin} // '/dev/null') or die msg(q{scan.stdin_open}, $opt->{stdin}, $!) . "\n";
  my $ok = open(my $fh, '-|', 'git', @args);
  open(STDIN, '<&', $saved) or die msg(q{scan.stdin_restore}, $!) . "\n";
  $ok or die msg(q{scan.git_start}, "@args", $!) . "\n";
  my @out = $opt->{nul} ? do { local $/ = "\0"; <$fh> } : <$fh>;
  close($fh) or die msg(q{scan.git_fail}, "@args", $? >> 8) . "\n";
  if ($opt->{nul}) { s/\0\z// for @out } else { chomp @out }
  return @out;
}

# ---- 1. 目的地 ----
sub ssh_hostname {
  my ($alias) = @_;
  open(my $err, '>&', \*STDERR) or die msg(q{scan.stderr_save}, $!) . "\n";
  open(STDERR, '>', '/dev/null');
  my $ok = open(my $fh, '-|', 'ssh', '-G', '--', $alias);
  open(STDERR, '>&', $err) or die msg(q{scan.stderr_restore}, $!) . "\n";
  return '' unless $ok;
  my $host = '';
  while (<$fh>) { $host = $1 if /^hostname\s+(\S+)/ }
  close($fh) or return '';
  return lc $host;
}

my ($host, $path) = ('', '');
if ($server) {
  ($host, $path) = (q{github.com}, "/$srv_slug");
} elsif ($remote_url =~ m{^([a-z][a-z0-9+.-]*)://(?:[^@/]*@)?([^/:]+)(?::\d+)?(/.*)?$}i) {
  my $scheme = lc $1;
  ($host, $path) = (lc $2, $3 // '');
  $host = ssh_hostname($host) if $scheme =~ /ssh/;
  ($host, $path) = ('local', $remote_url) if $scheme eq 'file';
} elsif ($remote_url =~ m{^(?:[^@/:]+@)?([^/:]+):(.*)$}) {
  ($host, $path) = (ssh_hostname($1), $2);
} else {
  ($host, $path) = ('local', $remote_url);
}
$host = 'unresolved' if $host eq '';
(my $repo_id = "$host/$path") =~ s{/+}{/}g;
$repo_id =~ s{(?:\.git)?/*$}{} unless $server;
# 服务端显示用原大小写（pre-receive 传入，只在与 slug 同一仓时采用）；allow 匹配本来就不分大小写
$repo_id = "github.com/$ENV{GG_SCAN_NAME}" if $server && lc($ENV{GG_SCAN_NAME} // q{}) eq $srv_slug;

# ---- 2. 规则 ----
my $dir = $server ? $srv_dir : $ENV{GITGATOR_POLICY_DIR} // "$ENV{HOME}/.config/gitgator";
gg_lang_file("$dir/config") unless $server || defined $ENV{GG_LANG};    # 客户端模式：语言照规则目录的 config
my @keywords;
open(my $kf, '<', "$dir/keywords") or fail(msg(q{scan.keywords_unreadable}, "$dir/keywords", $!));
while (<$kf>) {
  s/^\s+|\s+$//g;
  next if $_ eq q{} || /^#/;
  fail(msg(q{scan.keyword_empty}, $.)) if /^word:$/;
  push @keywords, $_;
}
close $kf;
# 私有判定现查 GitHub API（见 github_visibility），不用手写清单：手写清单会和真实可见性走偏。非 GitHub 仓按公开扫。
# GITGATOR_SCAN_CURL 只给测试换假 curl，且只在客户端模式、设了 GITGATOR_POLICY_DIR 时认。
my $vis = q{not-github};
(my $gh_slug = $path) =~ s{^/+|/+$}{}g;
if ($host eq q{github.com} && $gh_slug =~ ($server ? $SRV_SLUG_RE : $SLUG_RE)) {
  my $curl = $server ? $srv_curl : defined $ENV{GITGATOR_POLICY_DIR} && $ENV{GITGATOR_SCAN_CURL} ? $ENV{GITGATOR_SCAN_CURL} : q{/usr/bin/curl};
  $vis = github_visibility($curl, $server ? $srv_hdr : undef, $1, $2);
}
my $private = $vis eq q{private};
my %VIS_NOTE = (
  map { $_ => msg(qq{scan.vis.$_}) } qw(private public unknown not-github),
);
my %allow = map { $_ => 1 } grep { $_ ne q{} } split /\s*,\s*/, ($server ? q{} : $ENV{GITGATOR_SCAN_ALLOW} // q{});
# 同目录 allow：<仓> <路径通配> <规则通配>，只放过本仓这些路径的文件内容命中（上游测试夹具里改不了的假 key）
# 通配：** 跨目录，* 和 ? 不跨 /
sub glob_re {
  my ($g) = @_;
  my $re = join '', map { $_ eq '**' ? '.*' : $_ eq '*' ? '[^/]*' : $_ eq '?' ? '[^/]' : quotemeta } split /(\*\*|\*|\?)/, $g;
  return qr/^$re$/;
}
my @allow_paths;    # [路径正则, 规则正则]
if (open(my $af, '<', "$dir/allow")) {
  while (<$af>) {
    s/^\s+|\s+$//g;
    next if $_ eq '' || /^#/;
    my @f = split /\s+/;
    fail(msg(q{scan.allow_cols}, $.)) unless @f == 3;
    push @allow_paths, [glob_re($f[1]), glob_re($f[2])] if lc $f[0] eq lc $repo_id;
  }
  close $af;
}

my %rules = %SECRETS;
unless ($private) {
  for (@keywords) {
    # word:<词> 只按整词命中（前后不是字母数字），给在英文单词里常作片段出现的短词用
    if (/^word:(.+)$/) {
      $rules{"kw:" . lc $1} = qr/(?<![A-Za-z0-9])\Q$1\E(?![A-Za-z0-9])/i;
    } else {
      $rules{"kw:" . lc $_} = qr/\Q$_\E/i;
    }
  }
}
delete $rules{$_} for keys %allow;

my @hits;
# 输出前遮住所有密钥格式：文件名、ref 名、URL 里也可能带
sub mask {
  my ($s) = @_;
  $s =~ s/$_/substr($&, 0, 6) . '***'/ge for values %SECRETS;
  return $s;
}
# scan_text(位置, 文本, 是否认行内放行标记, 目的地旧版本的行集)：标记只对文件内容生效，树里的文件名、ref 名、提交说明不认；
# 旧版本里原样已有的行不报（已在目的地上，拦了也收不回）
my @log_hits;
my (@suggest, %suggested); # 服务端拦截时给可复制的 allow add：只对文件内容（allow 只放文件内容），路径含空白的写不进 allow，不给
sub scan_text {
  my ($where, $text, $marker_ok, $old, $path) = @_;
  # allow 清单同行内标记：只认文件内容，按文件路径匹配
  my @ok = $marker_ok && defined $path ? map { $_->[1] } grep { $path =~ $_->[0] } @allow_paths : ();
  my $line = 0;
  for my $l (split /\n/, $text) {
    $line++;
    next if $old && $old->{$l};
    next if $marker_ok && !$server && index($l, q{push-scan:allow}) >= 0;
    for my $rule (sort keys %rules) {
      next if grep { $rule =~ $_ } @ok;
      next unless $l =~ $rules{$rule};
      push @hits, mask("$where:$line  $rule  $&");
      push @log_hits, ($rule =~ /^kw:/ ? 'keyword' : $rule) . " $where:$line"; # 推送日志：关键词只记类别，不记词与命中原文
      push @suggest, "$path $rule" if $server && $marker_ok && defined $path && $path !~ /\s/ && !$suggested{"$path $rule"}++;
    }
  }
}

# ---- 3. 目的地已有的提交 ----
my @known;
if ($server) {
  open(my $fh, '<', $srv_snapshot) or die msg(q{scan.snapshot}, $srv_snapshot, $!) . "\n";
  my %u;
  @known = grep { /^[0-9a-f]{40,64}$/ && !$u{$_}++ && system('git', 'cat-file', '-e', "$_^{commit}") == 0 } map { (split /\s+/)[0] } <$fh>;
  close $fh;
} elsif (!$ENV{GITGATOR_SCAN_OFFLINE}) {
  local $ENV{GIT_SSH_COMMAND} = $ENV{GIT_SSH_COMMAND} // 'ssh -o BatchMode=yes -o ConnectTimeout=8';
  local $ENV{GIT_TERMINAL_PROMPT} = '0';
  open(my $err, '>&', \*STDERR) or die msg(q{scan.stderr_save}, $!) . "\n";
  open(STDERR, '>', '/dev/null');
  # git 交给 hook 的已是改写后的推送地址；ls-remote 会再套一次 insteadOf，问到的可能是别的仓 → 不一致就不排除
  my ($asked) = eval { local $SIG{__DIE__}; git_lines('ls-remote', '--get-url', '--', $remote_url) };
  my $ok = defined $asked && $asked eq $remote_url
    && open(my $ls, '-|', 'git', '-c', 'http.lowSpeedTime=8', '-c', 'http.lowSpeedLimit=1', 'ls-remote', '--', $remote_url);
  open(STDERR, '>&', $err) or die msg(q{scan.stderr_restore}, $!) . "\n";
  if ($ok) {
    my @oids = map { (split /\s+/)[0] } <$ls>;
    if (close $ls) {
      my %u;
      @known = grep { /^[0-9a-f]{40,64}$/ && !$u{$_}++ && system('git', 'cat-file', '-e', "$_^{commit}") == 0 } @oids;
    }
  }
}

# ---- 4. 本次新增的对象 ----
my %seen;
my %new;         # 本次新增的对象
my @objects;     # [oid, path]，同一对象在多条路径各一条
my @boundary;    # 新提交的父提交里目的地已有的那些：它们上的同路径对象就是「目的地旧版本」
for my $l (@ref_lines) {
  chomp $l;
  my ($lref, $loid, $rref, $roid) = split ' ', $l;
  next unless defined $roid;
  next if $loid =~ $ZERO;    # 删除远端 ref：不上传内容
  scan_text("ref $rref", $rref);
  scan_text("ref $lref", $lref);
  my @not = grep { $_ ne $loid } @known;
  push @not, $roid if $roid !~ $ZERO && system('git', 'cat-file', '-e', "$roid^{commit}") == 0;
  my ($rf, $revs) = tempfile('push-scan-revs.XXXXXX', TMPDIR => 1, UNLINK => 1);
  print $rf "$loid\n", map {"^$_\n"} @not;
  close $rf;
  for (git_lines({ stdin => $revs }, 'rev-list', '--objects', '--boundary', '--stdin')) {
    if (/^-([0-9a-f]+)$/) {
      push @boundary, $1 unless $seen{"-$1"}++;
      next;
    }
    my ($oid, $p) = split / /, $_, 2;
    $new{$oid} = 1;
    push @objects, [$oid, $p // ''] unless $seen{"$oid\0" . ($p // '')}++;
  }
  # rev-list 同一对象只报第一次见到的路径：同一新对象出现在别的路径时，那条路径的 allow 与旧版本要另判，
  # 否则先在 allow 路径或带旧行的路径出现，就能把同一份内容带到别处不被扫。逐个新提交与父提交比，补全 (对象, 路径)
  my ($cf, $commits) = tempfile('push-scan-commits.XXXXXX', TMPDIR => 1, UNLINK => 1);
  print $cf "$_\n" for git_lines({ stdin => $revs }, 'rev-list', '--stdin');
  close $cf;
  my @f = git_lines({ stdin => $commits, nul => 1 }, 'diff-tree', '--stdin', '-r', '-t', '-m', '--root', '--no-renames', '--no-commit-id', '-z');
  while (@f >= 2) {
    my ($meta, $p) = splice @f, 0, 2;
    my $oid = (split / /, $meta)[3];
    push @objects, [$oid, $p] if defined $oid && $new{$oid} && !$seen{"$oid\0$p"}++;
  }
}
exit 0 if !@objects && !@hits;

# 树对象按条目名逐行比，不按原始字节（字节里夹着兄弟条目的哈希，兄弟一变整棵树都像新的）
sub tree_names {
  my ($body, $hexlen) = @_;
  my @names;
  while ($body =~ /\G\d+ ([^\0]*)\0/gc) {
    push @names, $1;
    pos($body) += $hexlen / 2;
  }
  return join "\n", @names;
}

# ---- 5. 目的地旧版本 ----
# 测试夹具里的假 key、早已公开的文件名：文件每改一次就整份重拦，没法维护。
# 所以 blob / tree 只报边界提交上同路径旧版本里没有的行；改名、新路径、没有边界（新仓、问不到目的地）都按全新内容扫。
my %old;    # "类型\0路径" => { 行 => 1 }
if (@boundary) {
  my %u;
  # 带换行的路径会把 --batch 的一行查询拆成两行、错位后面所有结果：不查旧版本，按全新内容扫
  my @paths   = grep { !/\n/ && !$u{$_}++ } map { $_->[1] } @objects;
  my @queries = map { my $b = $_; map { [$_, "$b:$_"] } @paths } @boundary;
  my ($qf, $qlist) = tempfile('push-scan-old.XXXXXX', TMPDIR => 1, UNLINK => 1);
  print $qf "$_->[1]\n" for @queries;
  close $qf;
  open(my $oc, '-|', "git cat-file --batch < '$qlist'") or die msg(q{scan.catfile_start}, $!) . "\n";
  binmode $oc;
  for my $q (@queries) {
    my $head = <$oc>;
    die msg(q{scan.catfile_eof}) . "\n" unless defined $head;
    next unless $head =~ /^([0-9a-f]{40,64}) (\S+) (\d+)$/;    # 其余是「<查询> missing」：旧版本没有这条路径
    my ($oid, $type, $size) = ($1, $2, $3);
    read($oc, my $body, $size) == $size or die msg(q{scan.object_short}, $oid) . "\n";
    read($oc, my $nl, 1);
    next unless $type eq 'blob' || $type eq 'tree';
    $old{"$type\0$q->[0]"}{$_} = 1 for split /\n/, ($type eq 'tree' ? tree_names($body, length $oid) : $body);
  }
  close($oc) or die msg(q{scan.catfile_fail}) . "\n";
}

# ---- 6. 读原始内容 ----
my ($common) = git_lines('rev-parse', '--git-common-dir');
my ($lf, $list) = tempfile('push-scan.XXXXXX', TMPDIR => 1, UNLINK => 1);
print $lf "$_->[0]\n" for @objects;
close $lf;
open(my $cat, '-|', "git cat-file --batch < '$list'") or die msg(q{scan.catfile_start}, $!) . "\n";
binmode $cat;
for my $obj (@objects) {
  my $head = <$cat>;
  die msg(q{scan.catfile_eof}) . "\n" unless defined $head;
  my ($oid, $type, $size) = split ' ', $head;
  die msg(q{scan.object_missing}, $obj->[0]) . "\n" if !defined $size;
  my $body = '';
  read($cat, $body, $size) == $size or die msg(q{scan.object_short}, $oid) . "\n";
  read($cat, my $nl, 1);
  my $where = $obj->[1] ne '' ? "$obj->[1] (" . substr($oid, 0, 8) . ")" : "$type " . substr($oid, 0, 8);
  my $text = $type eq 'tree' ? tree_names($body, length $oid) : $body;
  scan_text($where, $text, $type eq 'blob', $old{"$type\0$obj->[1]"}, $obj->[1]);
  if ($type eq 'blob' && $body =~ m{\Aversion https://git-lfs\.github\.com/spec/v1\n} && $body =~ /^oid sha256:([0-9a-f]{64})$/m) {
    my $h = $1;
    my $file = "$common/lfs/objects/" . substr($h, 0, 2) . '/' . substr($h, 2, 2) . "/$h";
    if (open(my $lfs, '<:raw', $file)) {
      local $/;
      scan_text("$where [LFS]", scalar <$lfs>, 1, undef, $obj->[1]);
      close $lfs;
    } else {
      push @hits, mask "$where  lfs-unreadable  " . msg(q{scan.lfs_unreadable}, $h);
    }
  }
}
close($cat) or die msg(q{scan.catfile_fail}) . "\n";

# ---- 6. 判决 ----
# 推送日志（只服务端）：可见性与命中类别、位置交给 pre-receive 写日志；写不了不影响判决
if ($server && defined $ENV{GG_SCAN_OUT} && open(my $lo, '>', $ENV{GG_SCAN_OUT})) {
  print {$lo} "vis=$vis\n", map {"hit=$_\n"} @log_hits[0 .. ($#log_hits > 49 ? 49 : $#log_hits)];
  close $lo;
}
exit 0 unless @hits;
my $n = @hits;
print STDERR "\n[push-scan] " . msg(q{scan.summary}, mask($repo_id), $n) . "\n  $VIS_NOTE{$vis}\n";
print STDERR "  $_\n" for @hits[0 .. ($n > $MAX_REPORT ? $MAX_REPORT - 1 : $n - 1)];
print STDERR "  " . msg(q{scan.more}, $n - $MAX_REPORT) . "\n" if $n > $MAX_REPORT;
if (!$server) {
  print STDERR "\n  " . msg(q{scan.allow_hint_client}) . "\n\n";
} elsif (@suggest) {
  print STDERR "\n  " . msg(q{scan.allow_hint_server}) . "\n";
  print STDERR mask("    bin/gitgator allow add $repo_id $_") . "\n" for @suggest[0 .. ($#suggest > 4 ? 4 : $#suggest)];
  print STDERR "  " . msg(q{scan.more}, @suggest - 5) . "\n" if @suggest > 5;
  print STDERR "\n";
} else {
  print STDERR "\n  " . msg(q{scan.allow_hint_none}) . "\n\n";
}
exit 1;
