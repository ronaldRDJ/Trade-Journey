# CFD trading journal website

A static website that shows your journal from a Google Sheet and lets you add new trades by dropping in the MT5 report. Your data stays in the Google Sheet. This repository holds only code, so it is safe to publish.

```
Browser (GitHub Pages)  <-->  Apps Script web app  <-->  Google Sheet
   reads the MT5 file          checks your access key      Import tab (raw trades)
   shows the dashboard         reads and writes the sheet  Trades tab (calculated)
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
3. On the site go to **Add trades from MT5**, drop the file in, check the preview, and click **Add new trades**.

The site only adds trades it has not seen (matched by position ticket), so you can import the same period twice without duplicates. It also updates the MT5 balance on the Settings tab so the balance check stays current. **Replace all trades with this file** is there if you ever need to rebuild the Import tab.

## 5. Risk and reward calculator

The **Calculator** section works out stop loss, take profit and lot size for a reward to risk ratio such as 3:1. Pick what you know (profit target in $, max loss in $, target in pips, or stop loss in pips), choose the ratio, and it shows the pips, dollars, lots and, if you enter a price, the SL and TP price levels. It checks the trade against your risk limits from the Settings tab (max risk per trade, share of the remaining daily loss buffer, distance to the max loss floor) and suggests a smaller lot size when you are over. Without a connection it still does the dollar and pip maths.

Pip sizes come from the Instruments table on the Settings tab. If you set up the bridge before this feature existed, paste the new `apps-script/Code.gs`, then **Deploy > Manage deployments > New version**. Until then the site falls back to built-in values for gold and NAS100.

## Notes

- The Import tab holds up to 990 trades. Archive older trades to another tab before it fills up.
- Session, weekday and daily figures use the time offset on the Settings tab. Check that MT5 times match the offset you set.
- `vendor/` holds SheetJS (reads the .xlsx) and Chart.js (charts), so the site works with no external downloads.
- To change colours or layout, edit `css/style.css`. To change what is calculated, edit `js/app.js`. The calculated columns themselves live in the Trades tab of the sheet.
