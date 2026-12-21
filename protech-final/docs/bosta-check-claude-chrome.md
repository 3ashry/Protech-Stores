# Bosta customer check — Claude in Chrome scheduled task

Run this as a scheduled task in Claude in Chrome (e.g. every hour, 10:00–23:00),
in a Chrome profile that is signed in to both the Protech dashboard and
business.bosta.co.

## Instruction to paste

```
Check new Protech customers on Bosta.

1. Open https://protech-stores.vercel.app/bosta-check.html in a new tab.
   If it says to sign in to the dashboard, stop and tell me.
   If it says "Nothing to check right now", stop: nothing to do.
2. Open https://business.bosta.co/create-order in another tab.
   If Bosta asks to log in, stop and tell me (don't log in).
3. For EACH phone number on the Protech page, one at a time:
   a. In Bosta's Create Order page, clear the "Phone Number" field and type the phone.
   b. Wait up to 10 seconds for the line under the phone field
      (e.g. "This customer has a high delivery success rate").
   c. Copy that line exactly into the box under the same phone on the Protech page.
   d. Press the button that matches:
      - high success rate → "🟢 عالية · High"
      - medium / average → "🟡 متوسطة · Medium"
      - low / poor success rate, or a warning → "🔴 ضعيفة · Low"
      - new customer / no history → "⚪ عميل جديد / مفيش تاريخ · New / no history"
      - nothing appeared → "❓ مظهرش حاجة · Nothing shown"
4. NEVER press "Create Order" or "Confirm and Create Another" on Bosta, never
   fill any other Bosta field, and never change anything else on either site.
5. When done, close the Bosta tab without saving and tell me how many phones
   you checked and which ones were Low.
```
