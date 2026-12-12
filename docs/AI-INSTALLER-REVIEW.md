# OpenExtract AI desktop installer review

Test candidate from 75cd56c, with OpenExtract AI 0.3.0. This branch is for installer testing only. Do not publish these installers to the release feed.

1. Use a test account or a separate machine. Record the installed version before replacing a desktop app. Use a fictional backup. A cloud AI app receives records it reads.
2. Install on Apple silicon macOS or x64 Windows. Confirm the expected publisher, launch and check the test version in About.
3. With a compatible desktop AI app installed, open a sample backup. Look for Ask AI beside Help. Check that the price and privacy information are visible before connecting.
4. Review the requested settings change before approving it. Restart the AI client and ask “Which backup are you using?” Then ask it to show the source of a message you know is present.
5. Check the answer against the original. On an unused test profile check that three free questions are offered. Stop before checkout.
6. Return to the open backup and confirm that standard local search and export still work. Disconnect the test integration in the AI client when finished.

Claude on Windows cannot read encrypted backups in this build. Never paste a backup password in a chat. The setup guide is staged separately from production.
