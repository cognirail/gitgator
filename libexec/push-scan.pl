#!/usr/bin/perl
# =============================================================================
# push-scan.pl —— gitGator 的推送内容扫描器：本次新增的对象里出现敏感关键字或密钥格式就拦下。
#
# 两种模式
#   服务端（网关 pre-receive 调用，判决以此为准）：
#     push-scan.pl --server <policy 目录> <curl> <owner/repo> <ls-remote 快照文件> <上游 URL>
#     stdin 是 receive 三字段 <old> <new> <ref>；目的地已有的提交从快照取，不再问一次 GitHub。
#     不认行内 push-scan:allow、不认任何 GITGATOR_* 环境变量，例外只来自 policy/allow。
#   客户端（可选，挂在 pre-push hook 里提前报错）：push-scan.pl <remote 名> <remote URL>，stdin 同 git pre-push。
#     规则目录 GITGATOR_POLICY_DIR，默认 ~/.config/gitgator；目的地主机在规则目录的 skip-hosts 里（一行一个）就不扫；
#     目的地是 gitGator 网关（file:///Users/gitgator/repos/）也不扫：网关服务端用同一份规则判。
# 扫什么 本次 push 新增的全部对象的原始内容：提交（说明 + 作者/提交者）、树（文件名）、
#        blob（文件内容，二进制与 -diff 文件同样读）、附注 tag；外加 ref 名。
#        目的地已有的对象不扫；文件内容与文件名只报目的地旧版本（边界提交上同路径的 blob / tree）里没有的行。
#        改名、新路径、新仓、问不到目的地时没有旧版本，整份扫。提交说明、作者、附注 tag 始终整份扫。
#        Git LFS 指针文件：读本地 lfs/objects 里的真实内容整份扫，读不到就拦。
# 规则   密钥格式：内置（下方 SECRETS），所有目的地都查。
#        关键字：规则目录的 keywords，一行一个，大小写不敏感，默认按子串命中；写成 word:<词> 只按整词命中。# 开头为注释。
#        私有仓豁免：匿名访问 github.com/<owner>/<repo>，404 才算私有，只豁免关键字，不豁免密钥格式。
# 放行   规则目录的 allow：一行 <仓> <路径通配> <规则通配>，只放过该仓这些路径的文件内容。
#        客户端模式另认：文件内容里写了 push-scan:allow 的行不判；GITGATOR_SCAN_ALLOW=<规则>[,<规则>] 只放过点名的规则。
# 退出   0 放行 · 1 拦截。脚本自身任何错误（配置读不到、git 失败）一律 1：fail-closed。
# 依赖   perl 5（macOS 自带）· git · ssh。测试：bash test/push-scan.test.sh
# =============================================================================
use strict;
use warnings;
use File::Temp qw(tempfile);

my ($server, $srv_dir, $srv_curl, $srv_slug, $srv_snapshot);
(undef, $srv_dir, $srv_curl, $srv_slug, $srv_snapshot) = splice(@ARGV, 0, 5) if ($ARGV[0] // q{}) eq q{--server};
$server = defined $srv_slug;
my ($remote_name, $remote_url) = $server ? (q{origin}, $ARGV[0]) : @ARGV;
$remote_name //= q{origin};
$remote_url  //= q{};
die "--server 缺参数\n" if defined $srv_dir && !($server && $remote_url ne q{});
# 推往 gitGator 网关：判决在网关服务端做（它按 GitHub 实际可见性判），客户端不按网关路径误判
exit 0 if !$server && $remote_url =~ m{^file:///Users/gitgator/repos/};
# 先读完 stdin 的 ref 列表：后面的 ssh -G 等子进程会继承 stdin，不能让它们吃掉
my @ref_lines = <STDIN>;
@ref_lines = map { my ($o, $n, $r) = split q{ }; die "receive 输入格式异常\n" unless defined $r && $o =~ /^[0-9a-f]{40,64}$/ && $n =~ /^[0-9a-f]{40,64}$/; "$r $n $r $o\n" } @ref_lines if $server;
open(STDIN, '<', '/dev/null') or die "重定向 stdin 失败: $!\n";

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

sub fail { print STDERR "\n[push-scan] 拦截：$_[0]\n\n"; exit 1 }
$SIG{__DIE__} = sub { fail("扫描器出错，按拦截处理：$_[0]") };

# git_lines([{ stdin => 文件 }], 参数…)：跑 git 收集输出行；失败即 die（→ 拦截）
sub git_lines {
  my $opt  = ref $_[0] ? shift : {};
  my @args = @_;
  open(my $saved, '<&', \*STDIN) or die "保存 stdin 失败: $!\n";
  open(STDIN, '<', $opt->{stdin} // '/dev/null') or die "打开 $opt->{stdin} 失败: $!\n";
  my $ok = open(my $fh, '-|', 'git', @args);
  open(STDIN, '<&', $saved) or die "恢复 stdin 失败: $!\n";
  $ok or die "git @args 启动失败: $!\n";
  my @out = <$fh>;
  close($fh) or die "git @args 失败（退出码 " . ($? >> 8) . "）\n";
  chomp @out;
  return @out;
}

# ---- 1. 目的地 ----
sub ssh_hostname {
  my ($alias) = @_;
  open(my $err, '>&', \*STDERR) or die "保存 stderr 失败: $!\n";
  open(STDERR, '>', '/dev/null');
  my $ok = open(my $fh, '-|', 'ssh', '-G', '--', $alias);
  open(STDERR, '>&', $err) or die "恢复 stderr 失败: $!\n";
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
$repo_id =~ s{(?:\.git)?/*$}{};

# ---- 2. 规则 ----
my $dir = $server ? $srv_dir : $ENV{GITGATOR_POLICY_DIR} // "$ENV{HOME}/.config/gitgator";
if (!$server && open(my $sf, '<', "$dir/skip-hosts")) {
  while (<$sf>) { s/^\s+|\s+$//g; exit 0 if $_ ne '' && !/^#/ && lc $_ eq $host }
  close $sf;
}
my @keywords;
open(my $kf, '<', "$dir/keywords") or fail("读不到关键字表 $dir/keywords（$!）");
while (<$kf>) {
  s/^\s+|\s+$//g;
  push @keywords, $_ if $_ ne '' && !/^#/;
}
close $kf;
# 私有判定现查 GitHub：匿名访问仓页 404 = 私有（只豁免关键字）。别的 host、超时、限流、其他状态码一律按公开扫。
# 不用手写清单：手写清单会和真实可见性走偏。
# GITGATOR_SCAN_CURL 只给测试换假 curl，且只在客户端模式、设了 GITGATOR_POLICY_DIR 时认。
sub github_private {
  return 0 unless $host eq 'github.com' && $path =~ m{^/*([\w.-]+)/([\w.-]+?)(?:\.git)?/*$};
  my $curl = $server ? $srv_curl : defined $ENV{GITGATOR_POLICY_DIR} && $ENV{GITGATOR_SCAN_CURL} ? $ENV{GITGATOR_SCAN_CURL} : '/usr/bin/curl';
  open(my $fh, '-|', $curl, '-sI', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '8', "https://github.com/$1/$2") or return 0;
  my $code = <$fh> // '';
  close $fh;
  return $code eq '404';
}
my $private = github_private();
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
    fail("allow 第 $. 行要三列：<仓> <路径通配> <规则通配>") unless @f == 3;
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
    }
  }
}

# ---- 3. 目的地已有的提交 ----
my @known;
if ($server) {
  open(my $fh, '<', $srv_snapshot) or die "读不到快照 $srv_snapshot: $!\n";
  my %u;
  @known = grep { /^[0-9a-f]{40,64}$/ && !$u{$_}++ && system('git', 'cat-file', '-e', "$_^{commit}") == 0 } map { (split /\s+/)[0] } <$fh>;
  close $fh;
} elsif (!$ENV{GITGATOR_SCAN_OFFLINE}) {
  local $ENV{GIT_SSH_COMMAND} = $ENV{GIT_SSH_COMMAND} // 'ssh -o BatchMode=yes -o ConnectTimeout=8';
  local $ENV{GIT_TERMINAL_PROMPT} = '0';
  open(my $err, '>&', \*STDERR) or die "保存 stderr 失败: $!\n";
  open(STDERR, '>', '/dev/null');
  # git 交给 hook 的已是改写后的推送地址；ls-remote 会再套一次 insteadOf，问到的可能是别的仓 → 不一致就不排除
  my ($asked) = eval { local $SIG{__DIE__}; git_lines('ls-remote', '--get-url', '--', $remote_url) };
  my $ok = defined $asked && $asked eq $remote_url
    && open(my $ls, '-|', 'git', '-c', 'http.lowSpeedTime=8', '-c', 'http.lowSpeedLimit=1', 'ls-remote', '--', $remote_url);
  open(STDERR, '>&', $err) or die "恢复 stderr 失败: $!\n";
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
my @objects;     # [oid, path]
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
    push @objects, [$oid, $p // ''] unless $seen{$oid}++;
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
  open(my $oc, '-|', "git cat-file --batch < '$qlist'") or die "git cat-file 启动失败: $!\n";
  binmode $oc;
  for my $q (@queries) {
    my $head = <$oc>;
    die "git cat-file 提前结束\n" unless defined $head;
    next unless $head =~ /^([0-9a-f]{40,64}) (\S+) (\d+)$/;    # 其余是「<查询> missing」：旧版本没有这条路径
    my ($oid, $type, $size) = ($1, $2, $3);
    read($oc, my $body, $size) == $size or die "对象 $oid 读不完整\n";
    read($oc, my $nl, 1);
    next unless $type eq 'blob' || $type eq 'tree';
    $old{"$type\0$q->[0]"}{$_} = 1 for split /\n/, ($type eq 'tree' ? tree_names($body, length $oid) : $body);
  }
  close($oc) or die "git cat-file 失败\n";
}

# ---- 6. 读原始内容 ----
my ($common) = git_lines('rev-parse', '--git-common-dir');
my ($lf, $list) = tempfile('push-scan.XXXXXX', TMPDIR => 1, UNLINK => 1);
print $lf "$_->[0]\n" for @objects;
close $lf;
open(my $cat, '-|', "git cat-file --batch < '$list'") or die "git cat-file 启动失败: $!\n";
binmode $cat;
for my $obj (@objects) {
  my $head = <$cat>;
  die "git cat-file 提前结束\n" unless defined $head;
  my ($oid, $type, $size) = split ' ', $head;
  die "对象 $obj->[0] 缺失\n" if !defined $size;
  my $body = '';
  read($cat, $body, $size) == $size or die "对象 $oid 读不完整\n";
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
      push @hits, mask "$where  lfs-unreadable  本地没有 LFS 对象 $h，无法检查";
    }
  }
}
close($cat) or die "git cat-file 失败\n";

# ---- 6. 判决 ----
exit 0 unless @hits;
my $n = @hits;
print STDERR "\n[push-scan] 拦截：推往 " . mask($repo_id) . " 的内容命中 $n 处敏感规则" . ($private ? '（私有仓：只查密钥格式）' : '') . "\n";
print STDERR "  $_\n" for @hits[0 .. ($n > $MAX_REPORT ? $MAX_REPORT - 1 : $n - 1)];
print STDERR "  …另有 " . ($n - $MAX_REPORT) . " 处\n" if $n > $MAX_REPORT;
print STDERR $server ? "\n  确认是误报：在 ~/.config/gitgator/allow 登记后 bin/gitgator update + activate，或改内容后重推\n\n" : "\n  确认是误报：GITGATOR_SCAN_ALLOW=<规则>[,<规则>] git push ...（只放过点名的规则）\n\n";
exit 1;
