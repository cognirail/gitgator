Output "docs/assets/demo/02-keywords.gif"
Source docs/demo/setup.tape
Type "# Your keyword list: blocked on public repos"
Enter
Sleep 2500ms
Type "cat ~/.config/gitgator/keywords"
Enter
Sleep 2500ms
Type "echo 'Notes from the acme-corp call' > notes.md && git add notes.md && git commit -qm notes"
Enter
Sleep 2500ms
Type "git push origin main"
Enter
Sleep 8s
Screenshot "/tmp/gitgator-demo/shot-1.png"
Ctrl+L
Type "# ...and allowed on private ones"
Enter
Sleep 2500ms
Type "git push https://github.com/halo/notes.git main"
Enter
Sleep 8s
Screenshot "/tmp/gitgator-demo/shot-2.png"
