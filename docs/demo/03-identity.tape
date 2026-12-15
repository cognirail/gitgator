Output "docs/assets/demo/03-identity.gif"
Source docs/demo/setup.tape
Type "# A commit signed with your work email"
Enter
Sleep 2500ms
Type "grep identity ~/.config/gitgator/config"
Enter
Sleep 2500ms
Type "git commit -q --allow-empty -m 'fix typo' --author='Halo <halo@work.example>'"
Enter
Sleep 2500ms
Type "git push origin main"
Enter
Sleep 8s
Screenshot "/tmp/gitgator-demo/shot-1.png"
