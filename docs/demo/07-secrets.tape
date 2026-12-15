Output "docs/assets/demo/07-secrets.gif"
Source docs/demo/setup.tape
Type "# An AWS key in a private repo: still refused"
Enter
Sleep 1200ms
Type "echo 'aws_key = AKIAFAKEFAKEFAKEFAKE' > config.py"
Enter
Sleep 1200ms
Type "git add config.py && git commit -q -m 'add config'"
Enter
Sleep 1200ms
Type "git push https://github.com/halo/notes.git main"
Enter
Sleep 4s
