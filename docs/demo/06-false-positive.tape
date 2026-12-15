Output "docs/assets/demo/06-false-positive.gif"
Source docs/demo/setup.tape
Type "# A false positive: the rejection prints the fix"
Enter
Sleep 1200ms
Type "echo 'Forked from the acme-corp SDK (MIT)' > NOTICE && git add NOTICE && git commit -qm notice"
Enter
Sleep 1200ms
Type "git push origin main"
Enter
Sleep 5s
Hide
Type `echo 'github.com/halo/demo NOTICE kw:acme-corp' >> "$DEMO_ALLOW" && clear`
Enter
Sleep 300ms
Show
Type "# After: gitgator allow add github.com/halo/demo NOTICE kw:acme-corp (confirm + password)"
Enter
Sleep 1200ms
Type "git push origin main"
Enter
Sleep 4s
