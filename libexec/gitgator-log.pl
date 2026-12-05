#!/usr/bin/perl
# =============================================================================
# gitgator-log.pl <日志文件> <键=值>… —— 推送日志：往 <日志文件> 追加一行 JSON（ts 自动加），超过 5 MB 先轮转成 <文件>.1
#   每行以 {"ts":"<本地时间>" 开头；同一个键出现多次 → 数组（hit=…、ref=…）。调用方只传脱敏后的值：不传令牌、URL 里的 userinfo、命中的原文、邮箱。
#   写失败不影响推送：只往 stderr 打一行，退出 0（日志用来看功能是否正常，不是判决的一部分）。
#   网关（pre-receive，gitgator 身份）写 /var/log/gitgator/push.jsonl；helper（你的账号）写 ~/.local/state/gitgator/route.jsonl。
# =============================================================================
use strict;
use warnings;
use JSON::PP ();
use POSIX qw(strftime);

my $MAX = 5 * 1024 * 1024;
my $file = shift @ARGV;
exit 0 unless defined $file && $file ne q{};
my $ts = strftime('%Y-%m-%dT%H:%M:%S%z', localtime);
my %rec;
my %multi = map { $_ => 1 } qw(ref hit);
for my $kv (@ARGV) {
  my ($k, $v) = split /=/, $kv, 2;
  next unless defined $v && $k =~ /^[a-z_]+$/;
  if ($multi{$k}) { push @{ $rec{$k} }, $v } else { $rec{$k} = $v }
}
# ts 放第一个键：读的一方（bin/gitgator log、doctor）按行首时间排序与按天过滤，不用解析 JSON
my $rest = JSON::PP->new->canonical->encode(\%rec);
my $line = qq({"ts":"$ts") . ($rest eq '{}' ? '}' : ',' . substr($rest, 1)) . "\n";
eval {
  rename $file, "$file.1" if -s $file && -s _ > $MAX;
  my $old = umask 022;
  open(my $fh, '>>', $file) or die "$!\n";
  umask $old;
  print {$fh} $line or die "$!\n";
  close $fh or die "$!\n";
  1;
} or print STDERR "[gitgator] log $file: $@";
exit 0;
