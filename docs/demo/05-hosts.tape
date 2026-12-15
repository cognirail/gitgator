Output "docs/assets/demo/05-hosts.gif"
Source docs/demo/setup.tape
Type "# Other hosts in pass_hosts are pushed as-is, with your own credentials"
Enter
Sleep 2500ms
Type "grep hosts ~/.config/gitgator/config"
Enter
Sleep 2500ms
Type "git remote add gitlab http://gitlab.localhost:8929/team/app.git"
Enter
Sleep 2500ms
Type "echo 'v2' > version.txt && git add version.txt && git commit -qm v2"
Enter
Sleep 2500ms
Type "git push gitlab main"
Enter
Sleep 6s
Screenshot "/tmp/gitgator-demo/shot-1.png"
Ctrl+L
Type "# A repo that also points at a work host never goes to GitHub"
Enter
Sleep 2500ms
Type "git push origin main"
Enter
Sleep 8s
Screenshot "/tmp/gitgator-demo/shot-2.png"
