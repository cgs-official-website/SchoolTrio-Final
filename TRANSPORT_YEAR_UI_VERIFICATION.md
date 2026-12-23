# Transport Academic-Year Workflow — Manual UI Verification Script

Run against the disposable database (`127.0.0.1:55432 / schooltrio_disposable_test`, or another verified non-production test database). Do **not** run against Railway/production.

---

## Preconditions
1. Disposable database contains at least:
   - School with two academic years: Current (`2026-2027`, `ACTIVE`, `isCurrent = true`) and Upcoming (`2027-2028`, `UPCOMING`, `isCurrent = false`).
   - Registered Vehicles (e.g. `TN33REAL01`), Routes (`Route North`, `Route South`), shared Bus Stops (`Central Stop`, `East Gate`), Stop-Route Links, and `2026-2027` Bus Fees.
   - Active students mapped to `2026-2027` transport, plus `2027-2028` enrolments covering `PROMOTED` (`isDraft = false`), `ACTIVE` (`isDraft = false`), `DRAFT` (`isDraft = true`), and `TRANSFERRED`/`WITHDRAWN` (`isDraft = false`).

---

## Step 1: Current Year Unchanged Behaviour
1. Log in as School Admin and select the **Current Year (`2026-2027`)** in the top Academic Year dropdown.
2. Navigate to **Admin → Transport Management**.
3. **Expected result:**
   - All five tabs render identically to baseline: **Bus Route | Bus Stop | Bus Fee Entry | Manage Transport Students | Vehicle**.
   - Creating, editing, or searching vehicles, routes, stops, fee entries, and student mappings works unchanged with no extra banners or prompts.
   - Trying to create a live fee entry in **Bus Fee Entry** with a due date inside `2027-2028` is rejected with an error pointing to the Transport Academic Year Setup workflow.

---

## Step 2: Switch to Upcoming Year — Start Card
1. Switch the top Academic Year dropdown to **`2027-2028` (Upcoming)**.
2. **Expected result:**
   - If `2027-2028` has no setup yet, a single Start card renders: `Set up transport for 2027-2028 by copying from 2026-2027`, showing real counts (`Routes`, `Stop links`, `Fee rows`, `Eligible students`) and a **`Start setup`** button (plus the **`Vehicle`** tab for shared fleet access).
   - If only 1 previous/current year has data, the `"Copy data from"` dropdown does not appear; if multiple source years exist, changing it refreshes preview counts.
   - If overview fails to load, an API error card with **Retry** is displayed (no dummy data).

---

## Step 3: Start Setup & Use the Exact Same 5 Tabs
1. Click **Start setup**.
2. **Expected result:**
   - Above the tabs, a slim status bar shows `2027-2028`, badge **DRAFT**, compact counts (`Routes`, `Stops`, `Fees ready`, `Students approved`), actions (**Approve setup**, **Cancel setup**), and a disabled **Generate invoices** button with tooltip/note `Available once 2027-2028 becomes current`.
   - Below it, the **exact same 5 tabs** render: **Bus Route | Bus Stop | Bus Fee Entry | Manage Transport Students | Vehicle** (no stepper, no `"Transport Workflow"` tab, no `"Shared Fleet Vehicles"` tab).
   - **Bus Route:** Carried routes appear; clicking **Add Bus Route** or editing creates/updates only `2027-2028` year routes. Switch back to `2026-2027` to verify brand-new/edited upcoming routes do **not** appear in `2026-2027`.
   - **Bus Stop:** Carried stops & route links appear; clicking **Add Bus Stop** creates a year-only draft stop (`transport_year_stops`) without leaking to `2026-2027`. Unlinking a stop used by a student assignment shows a clear conflict error.
   - **Bus Fee Entry:** Carried fees show prefilled reference amounts and calendar due dates shifted to `2027-2028` with badge **`Carried, please confirm`**. Quick Confirm icons and **`Confirm all carried fees`** mark them **Confirmed** (`READY`). Trying a date outside `2027-2028` is rejected.
   - **Manage Transport Students:** Standard/Section filters and student list come only from confirmed `2027-2028` enrolments (`ACTIVE`/`PROMOTED`/`RETAINED`). Continuing students carry **`Carried, proposed`**; new/edited mappings work identically to live mode; **`Refresh proposals`**, row **Approve**, **`Approve all`**, **Edit**, and **Unmap** work cleanly. A collapsed **`Not continuing in 2027-2028`** panel at the bottom expands to list graduated/transferred/withdrawn/unconfirmed students with real reasons.
   - **Vehicle:** Shows the shared fleet notice `"Vehicles are shared across all academic years. Adding or editing a vehicle here updates the shared fleet."` Editing a vehicle updates the shared fleet without mutating live route links.

---

## Step 4: Approve Blockers Modal, Read-Only Mode, Reopen & Cancel
1. Before confirming fees, click **Approve setup** in the slim status bar.
   - **Expected:** A **Blockers modal** opens listing remaining items (e.g., unconfirmed fees), each with a **Go to item** link that switches directly to the corresponding tab and highlights the row.
2. Confirm all carried fees and click **Approve setup**.
   - **Expected:** Status badge changes to **APPROVED** with a lock icon. All tabs become **read-only** (Add/Edit/Delete/Approve/Confirm controls hidden); **Reopen** appears in the status bar.
3. Click **Reopen**, enter a reason, and submit → setup returns to **DRAFT** and edit controls re-enable. Approve again before testing activation.

---

## Step 5: Academic Year Switch Guard, Activation & Delayed Billing
1. Try switching current year to `2027-2028` while Transport setup is `DRAFT` → rejected with blocker message.
2. After **Approve setup**, switch current year to `2027-2028` via **Academic Years → Set Current**.
   - **Expected:**
     - `2027-2028` Transport setup becomes **ACTIVATED** (`Read-only`).
     - Brand-new `2027-2028` year routes & stops appear once in `2027-2028` live tabs; only `APPROVED` student assignments are mirrored; **0 invoices** exist yet for `2027-2028`.
3. Click **Generate / Sync Year Invoices** in the green banner.
   - **Expected:** Invoices are generated once for `APPROVED` students; clicking again reports `0 created, 0 updated`; `2026-2027` Paid/Pending invoices remain byte-identical.

---

## Step 6: Switch Years & Fee Reports Verification
1. Switch rapidly between `2026-2027`, `2027-2028`, and any third year (`2028-2029`). Verify search inputs, modals, and rows reset cleanly with zero stale state.
2. Open **Fees & Payments → Fee Reports → Transport Report** across `2026-2027` and `2027-2028` and confirm historic and new-year counts match database records.
