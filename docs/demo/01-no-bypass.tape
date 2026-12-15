Output "docs/assets/demo/01-no-bypass.gif"
Source docs/demo/setup.tape
Type "# An agent commits an internal name and skips the hooks"
Enter
Sleep 2500ms
Type "echo 'Launch plan for acme-corp' > plan.md && git add plan.md && git commit -qm plan"
Enter
Sleep 2500ms
Type "git push --no-verify origin main"
Enter
Sleep 6s
Type "# Your account has no GitHub write token: every push goes through the gateway"
Enter
Sleep 8s
Screenshot "/tmp/gitgator-demo/shot-1.png"
