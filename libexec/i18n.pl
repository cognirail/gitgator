# i18n.pl —— perl 侧的 msg，与 i18n.sh 同义、共用 i18n/<lang>：msg(<key>, 参数…) 返回按 sprintf 套好的文案。
#   值里 \n 是换行，\\ 是反斜杠，%s 按顺序填参数。语言：GG_LANG（zh|en）> 同目录 policy/lang > zh；
#   key 在所选语言里缺就回落 zh，zh 也缺就返回 key 本身。文件按字节读，不解码，原样输出。
use strict;
use warnings;

my $gg_i18n_dir = __FILE__ =~ m{^(.*)/} ? $1 : q{.};
our $GG_LANG;
my %gg_tables;

# gg_lang_file(<文件>)：文件里有 zh / en（policy/lang 的单行，或 config 的 lang = 行）就切到它，返回是否切了
sub gg_lang_file {
  my ($f) = @_;
  open(my $h, '<', $f) or return 0;
  while (<$h>) {
    if (/^\s*(?:lang\s*=\s*)?(zh|en)\s*$/) { $GG_LANG = $1; return 1 }
  }
  return 0;
}
$GG_LANG = $ENV{GG_LANG} // q{};
gg_lang_file("$gg_i18n_dir/policy/lang") unless $GG_LANG =~ /^(?:zh|en)$/;
$GG_LANG = q{zh} unless $GG_LANG =~ /^(?:zh|en)$/;

sub gg_table {
  my ($lang) = @_;
  $gg_tables{$lang} //= do {
    my %t;
    if (open(my $h, '<', "$gg_i18n_dir/i18n/$lang")) {
      while (my $line = <$h>) {
        chomp $line;
        $t{$1} = $2 if $line =~ /^([A-Za-z0-9_.-]+)=(.*)$/;
      }
    }
    \%t;
  };
}

sub msg {
  my ($k, @args) = @_;
  my $f = gg_table($GG_LANG)->{$k} // gg_table(q{zh})->{$k};
  return $k unless defined $f;
  $f =~ s/\\(.)/$1 eq q{n} ? "\n" : $1/ge;
  return sprintf($f, @args);
}

1;
