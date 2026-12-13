# Connecting the shared sheet (about 10 minutes, once)

Magpie writes your shared expenses into your shared expense sheet and reads your
partner's rows from it, through a small script attached to the sheet. Only the sheet's
owner can do this setup. The script runs as you; anyone with its web address and the
secret can read and change the sheet, so keep both private.

## Attach the script

- [ ] In Magpie, make sure your partner has a person account (Accounts → add one of kind
  **person** if not).
- [ ] In Magpie, open **Settings → Shared sheet**. Pick your partner's account under
  **Partner's account**, and under **Your Paid column** pick the one with your name in the
  sheet's header (**The first** when your Paid column comes before your partner's).
- [ ] Click **Make a secret**. Save the value in your password manager: every device connects
  with it, and Magpie shows it only until the first device connects. Leave the page open; you
  paste the value into the script in a later step.
- [ ] Open the shared sheet in Google Sheets and choose **Extensions → Apps Script**. A
  script editor opens in a new tab.
- [ ] In the editor, select all of the starter code in `Code.gs`, delete it, and paste the
  whole of [`scripts/sheet-link.js`](../scripts/sheet-link.js) in its place. Save with Ctrl+S.
- [ ] In the editor, click **Project Settings** (the gear in the left bar), scroll to
  **Script Properties**, click **Add script property**, enter `SECRET` as the property and
  the value from Magpie's **Make a secret** as the value, then **Save script properties**.

## Deploy it

- [ ] In the editor, click **Deploy → New deployment**, click the gear next to "Select
  type" and pick **Web app**. Set **Execute as: Me** and **Who has access: Anyone** (not
  "Anyone with a Google account"), then click **Deploy**.
- [ ] Approve the access request. Google shows "Google hasn't verified this app" because the
  script is your own and unpublished: click **Advanced → Go to (project name) (unsafe) →
  Allow**. Any other warning: stop and ask.
- [ ] Copy the **Web app URL** (it ends in `/exec`).

## Connect each device

- [ ] On each device, in Magpie **Settings → Shared sheet**, pick the same partner's account and
  Paid column, paste the web address and the secret from your password manager, then click
  **Connect**. A brand-new deployment can answer "permission" errors for a
  few minutes; wait and click **Connect** again.

The first connection adds a hidden **Magpie ID** column to the year tab and fills it in.
Leave that column alone; it is how Magpie finds its rows after you or your partner move them.

A row typed into the sheet that Magpie can't read (no date, a date like "Sept 29" without the
year, an amount or percent it doesn't recognise) shows in **Review** as "Needs fixing in the
sheet" with its row number. Fix it in the sheet; the entry clears on the next sync.

## When Magpie says the script is out of date

- [ ] In the script editor, replace the code with the current `scripts/sheet-link.js` and
  save.
- [ ] Click **Deploy → Manage deployments**, the pencil on your deployment, set **Version:
  New version**, and click **Deploy**. The web address stays the same, so no device needs
  re-connecting.

## Each new year

Magpie never creates a year tab. Add the new year's tab with its carry-over row as usual;
until it exists, rows dated in that year wait in Magpie, and the nav says so.
