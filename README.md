# ClearLedger

Create invoices and track what has been paid. A Windows desktop app.

## Install

Download the latest `ClearLedger Setup` file from the **Releases** page and run it.
The installer is not signed, so Windows may say it "protected your PC". Click
**More info**, then **Run anyway**.

ClearLedger checks for new versions itself and offers to install them.

Your records stay on your own computer, in `Documents\ClearLedger`.

## Releasing an update

1. Make and test your changes (`npm start` runs the app).
2. Commit them: `git add -A` then `git commit -m "What changed"`.
3. `npm version patch` (use `minor` for new features). This raises the version number.
4. `git push --follow-tags`
5. Wait for the **Release** workflow on GitHub to finish, then open **Releases**,
   check the draft and click **Publish release**.
