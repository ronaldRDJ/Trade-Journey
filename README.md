# CFD trading journal website

A static website that shows your journal from a Google Sheet and lets you add new trades by dropping in the MT5 report. Each person has their own profile with a PIN, and each profile can hold several trading accounts. Your data stays in the Google Sheet. This repository holds only code, so it is safe to publish.

```
Browser (GitHub Pages)  <-->  Apps Script web app  <-->  Google Sheet
   reads the MT5 file          checks key and PIN          Profiles tab (names, PIN hashes)
   shows the dashboard         reads and writes the sheet  Accounts tab (balance, rules)
                                                           Journal tab (every trade)
```

## 1. Set up the bridge in Google Sheets (5 minutes)

1. Open your **CFD Trading Journal** sheet.
2. Choose **Extensions > Apps Script**.
3. Delete the code in the editor and paste in everything from `apps-script/Code.gs`. Click **Save**.
4. In the function dropdown at the top, choose `setupToken`, click **Run**, and approve the permissions Google asks for.
5. Open **Execution log** at the bottom. Copy the line `Your access key: ...`. This is your access key.
6. Click **Deploy > New deployment**. Click the gear icon, choose **Web app**.
   - Execute as: **Me**
   - Who has access: **Anyone**
7. Click **Deploy** and copy the **Web app URL** (it ends in `/exec`).

Anyone who has both the URL and the key can read and write your trades, so keep the key private. The URL alone does nothing.

If you change `Code.gs` later, use **Deploy > Manage deployments**, edit the deployment, and choose **New version**. The URL stays the same.

## Profiles and PINs

- On first open the site shows **Who's trading?**. Choose **Add profile**, enter a name, a PIN of 4 to 6 digits, and the first account (label, start balance, rule percentages).
- If you used an earlier version, the first profile you create offers to **move your existing trades** into its first account. Only one profile can adopt them. Those rules are flagged as placeholders until you open **Edit account** and save.
- The account dropdown at the top switches between a person's accounts, or shows **All accounts** combined. Rule gauges and the calculator limits belong to one account, so they ask you to pick one.
- **Lock** asks for the PIN again. **Switch profile** returns to the profile list. A tab stays unlocked until it is closed.
- PINs are stored as salted hashes and checked by the Apps Script, never in the browser. After 5 wrong tries a profile is locked for 15 minutes.
- **Forgot a PIN?** Open the Profiles tab in the Google Sheet, clear the PIN hash, salt, failed tries and lock cells of that row, and delete the row. The person adds the profile again; to keep their trades, leave the Journal and Accounts rows as they are.
- A PIN keeps casual visitors out. It is not strong security: whoever owns the Google Sheet can read every profile in it, and anyone with the site, the web app URL and the access key can try PINs.

## 2. Put the website on GitHub with VS Code

1. In VS Code choose **File > Open Folder** and open this folder.
2. Open the terminal (**Terminal > New Terminal**) and run:

   ```
   git init
   git add .
   git commit -m "CFD journal website"
   git branch -M main
   ```
3. On github.com create a new **public** repository (for example `cfd-journal`) with no README. GitHub Pages is free only for public repositories. Nothing in this folder is private.
4. Back in the terminal, replace `YOUR-NAME` and run:

   ```
   git remote add origin https://github.com/YOUR-NAME/cfd-journal.git
   git push -u origin main
   ```
5. On GitHub open **Settings > Pages**. Under **Build and deployment** choose **Deploy from a branch**, branch `main`, folder `/ (root)`, then **Save**.
6. After a minute your site is live at `https://YOUR-NAME.github.io/cfd-journal/`.

## 3. Connect the site to your sheet

1. Open your site and click **Connect**.
2. Paste the Web app URL and the access key, then click **Save and load**.

They are stored in your browser only, so you do this once per browser or phone.

## 4. Add future trades

1. In MT5 desktop, open the **History** tab, choose the period, right-click and choose **Positions**.
2. Right-click again and choose **Report > Open XML (MS Excel)**. Save the file.
3. On the site go to **Add trades from MT5**, drop the file in, choose which account the trades belong to, check the preview, and click **Add new trades**.

The site only adds trades that account has not seen (matched by position ticket), so you can import the same period twice without duplicates. It also updates that account's MT5 balance so the balance check stays current. **Replace all trades with this file** replaces only the chosen account's trades.

## 5. Risk and reward calculator

The **Calculator** section works out stop loss, take profit and lot size for a reward to risk ratio such as 3:1. Pick what you know (profit target in $, max loss in $, target in pips, or stop loss in pips), choose the ratio, and it shows the pips, dollars, lots and, if you enter a price, the SL and TP price levels. It checks the trade against your risk limits from the Settings tab (max risk per trade, share of the remaining daily loss buffer, distance to the max loss floor) and suggests a smaller lot size when you are over. In the two pip modes the lot size field is optional: leave it blank and the calculator suggests the largest lot size that stays inside your limits, or type your own and it shows your risk and reward for it, with the suggested maximum next to it. Without a connection it still does the dollar and pip maths.

Pip sizes come from the Instruments table on the Settings tab. If you set up the bridge before this feature existed, paste the new `apps-script/Code.gs`, then **Deploy > Manage deployments > New version**. Until then the site falls back to built-in values for gold and NAS100.

## If the page looks wrong after an update

Browsers and GitHub Pages cache files for a few minutes. If you see old messages such as "Connection problem" or half-styled screens, press **Ctrl+F5** (Cmd+Shift+R on Mac) once. The page links carry a version number (`?v=10` in `index.html`); raise it whenever you change `css/style.css` or `js/app.js` so every browser fetches the new files.

## TradingView paper trading

1. In TradingView open the Paper Trading panel and export. You get several CSV files.
2. On the site open **Import** and drop **trade-history** and **order-history-all** (and **balance-history** if you like) together. The other files (positions, orders-all, activity-log) are not needed and are ignored.
3. Make a separate account first (account menu, **+ Add account**) with the start balance in the file, usually 100,000, and a time offset of 0 when the file times are in your own time zone (IST).
4. Check the preview and add the trades. Importing the same export again adds nothing twice.

How it maps: trade-history gives the closed trades and the profit. order-history-all adds the exact seconds and the stop loss and take profit levels. Sizes are converted from TradingView units to lots using the instruments table (20 ounces of gold is 0.20 lots, 10 NAS100 units is 1.00 lot), and the original units are kept in a Units column on the Trades table and in the trade details. Exchange prefixes are removed (`OANDA:XAUUSD` becomes `XAUUSD`). The site warns when the start balance in the file does not match the account you are importing into, so paper trades do not end up in a prop-firm account by mistake.

After updating Code.gs, deploy a new version. The Journal tab gets a new Units column on its own.

## Notes

- The Journal tab holds up to 15,000 trades across all profiles.
- Session, weekday and daily figures use each account's time offset (set in Edit account). Check that MT5 times match the offset you set.
- The older Import, Trades and Dashboard tabs are no longer used by the website. They keep working as a spreadsheet of their own. The Settings tab still holds the instruments table (contract and pip sizes).
- After updating Code.gs, use **Deploy > Manage deployments > New version**. The new site needs the new script: an old script does not know about profiles.
- `vendor/` holds SheetJS (reads the .xlsx) and Chart.js (charts), so the site works with no external downloads.
- To change colours or layout, edit `css/style.css`. To change what is calculated, edit `js/app.js`. The calculated columns themselves live in the Trades tab of the sheet.
