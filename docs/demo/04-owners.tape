Output "docs/assets/demo/04-owners.gif"
Source docs/demo/setup.tape
Type "# Pushes go only to the owners you list"
Enter
Sleep 2500ms
Type "grep owners ~/.config/gitgator/config"
Enter
Sleep 2500ms
Type "git push https://github.com/someone/demo.git main"
Enter
Sleep 8s
Screenshot "/tmp/gitgator-demo/shot-1.png"
