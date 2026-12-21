# Transport Module — Academic Year Workflow Analysis

## 1. Current-Year Workflow & Confirmation of Section 1 Facts

### Current-Year Operational Flow
```
TransportVehicle (Shared Fleet Master)
  └─> TransportRoute (Driver text + capacity)
        └─> BusStop <-> BusStopRoute (Shared stops + KM distance in slabName)
              └─> BusFee (STOP override or SLAB range; dueDate; twoWayAmount)
                    └─> Student.{transportRouteId, busStopId, travelMode, transportEffectFrom}
                          └─> syncTransportInvoices -> FeeStructure + Invoice ("Transport Fee")
```

### Section 1 Re-Confirmation & Exact Findings in Code
Every fact in Prompt Section 1 was re-confirmed directly against the repository before making any edits:

1. **Fact 1 (Immediate Billing on BusFee Write) — CONFIRMED:**
   - `transport.v2.service.js` (`createBusFee`, `updateBusFee`, `deleteBusFee`) invokes `syncTransportInvoices(schoolId, mappedStudentIds, tx)` inside the same transaction.
   - `syncTransportInvoices` loads all `BusFee` rows in the tenant (`tx.busFee.findMany({ where: { schoolId } })`), skips only due dates in a `CLOSED` year (`isLocked`), and creates `FeeStructure` + `Invoice` rows immediately. Placing an upcoming-year fee in `bus_fees` before activation would therefore bill current-year mapped students immediately.
2. **Fact 2 (Unscoped Stale Invoice Cancellation) — CONFIRMED:**
   - `transport.billing.js` lines 307–324 cancel **every** `Pending` transport invoice whose `busFeeId` is not in the currently desired set (unless `isLocked(dueDate)` is true, i.e., `CLOSED` year with `yearScopingEnabled = true`). Without year scoping, syncing on a new year could cancel prior/current-year unpaid transport dues.
3. **Fact 3 (Unstamped Transport FeeStructures & Invoices) — CONFIRMED:**
   - `transport.billing.js` lines 134–145 (`tx.feeStructure.create`) and 248–261 (`tx.invoice.create`) do not set `academicYearId` (left `NULL`). Unstamped rows are resolved as belonging to the current year by `resolveEffectiveInvoiceYear` (`invoice-year.helper.js`).
4. **Fact 4 (Year Switch Does Not Touch Transport) — CONFIRMED:**
   - `academic-years/academic-year.service.js` `makeCurrent` (called by `setCurrentYear` and `syncCurrentFromSetting`) calls `syncOperationalAssignmentsForCurrentYear` (`year-setup.helper.js`), which updates `SectionClassTeacher`, `Class`, `Section`, `StaffProfile`, and mirrors `Student.{classId, sectionId, rollNumber, status}` from `StudentAcademicYearEnrollment`, while leaving `Student.{transportRouteId, busStopId, travelMode, transportEffectFrom, pickupStopId}` untouched.
5. **Nuances & Differences Discovered in Code:**
   - **`academicYearContext` middleware (`backend/src/middleware/academic-year.middleware.js`):** Sets both `req.academicYear` (only follows `X-Academic-Year` when `yearScopingEnabled === true`) and `req.requestedAcademicYear` (follows `X-Academic-Year` for admins regardless of `yearScopingEnabled`). However, `transport.v2.controller.js` `listBusFees` passes `req.academicYearScoped ? req.academicYear : null`, and all other current-year Admin Transport routes ignore `academicYearId`.
   - **Student enrollment eligibility schema (`student-year.service.js` & `schema.prisma`):** `StudentAcademicYearEnrollment` does **not** have a `promotionStatus` column; confirmation & eligibility use `isDraft: false` and `status: { in: ['ACTIVE', 'PROMOTED', 'RETAINED'] }` (`ELIGIBLE_PROMOTION_STATUSES`), excluding `DRAFT`, `TRANSFERRED`, `WITHDRAWN`, and `GRADUATED`.
   - **`transport.v2.service.js` cross-year SLAB overlap check (L194–205):** `validateFeeTarget` checks `slabsOverlap` against all `bus_fees` rows across all years rather than filtering by academic year; draft fees avoid cross-year false conflicts before activation, and activation replaces live active rules cleanly.
   - **`transport.report.service.js`:** Already resolves class/section/roll/category placement per year via `loadStudentPlacementMap` + `resolveStudentPlacement` and populates `academicYearId`, `academicYearName`, `isArrears`, and `isCarryForward`. However, `routeFields(s)` still reads live `Student.transportRoute` and `Student.busStop` regardless of the selected year (Section 1.4).
   - **Tenant Extension quirk (`database/tenant-extension.js`):** Prisma `.update()`/`.delete()`/`.findUnique()` with `{ where: { id } }` are rewritten to `{ where: { schoolId_id: { schoolId, id } } }`. All new Prisma models MUST define `@@unique([schoolId, id])`.

---

## 2. Frontend Screens & API Inventory

| Screen / Component | File | Current API Calls |
|---|---|---|
| Transport Page & Routes / Vehicles tabs | `frontend/src/pages/Admin/TransportManagement.jsx` | `listRoutes`, `createRoute`, `updateRoute`, `deleteRoute`, `listVehicles`, `createVehicle`, `updateVehicle`, `deleteVehicle`, `listTransportAssignments`, `unassignStudentFromRoute`, `getSchoolSettings` |
| Bus Stops tab | `frontend/src/pages/Admin/transport/BusStopTab.jsx` | `listBusStops`, `createBusStop`, `updateBusStop`, `deleteBusStop` |
| Bus Fee tab | `frontend/src/pages/Admin/transport/BusFeeTab.jsx` | `listBusFees`, `listBusStops`, `createBusFee`, `updateBusFee`, `deleteBusFee` |
| Student Mapping tab | `frontend/src/pages/Admin/transport/StudentMappingTab.jsx` | `listTransportAssignments`, `listClasses`, `listBusStops`, `listStudents`, `createStudentMappings`, `updateStudentMapping`, `deleteStudentMapping` |
| Academic Year Header Context | `frontend/src/context/AcademicYearContext.jsx`, `frontend/src/api/client.js` | Injects `X-Academic-Year` only when `selected && !selected.isCurrent` |
| Fee Reports → Transport Tab | `frontend/src/pages/Admin/FeeReports/...` | `GET /api/v1/transport/reports/students`, `GET /api/v1/transport/reports/payments` |

---

## 3. Data Model Classification

| Model | Classification | Rationale |
|---|---|---|
| `TransportVehicle` | **Shared Fleet Master** | Physical buses/vehicles are shared across academic years; never duplicated per year. |
| `BusStop` | **Shared Master** | Physical stops and distances (`slabName`, `geocode`) are reused across years. |
| `RouteStop`, `Student.pickupStopId` | **Legacy Untouched** | Superseded by v2 `BusStop` / `BusStopRoute`; preserved for backward compatibility only. |
| `TransportRoute`, `BusStopRoute`, `BusFee` | **Current-Year Live Operational State** | Holds active routes, active stop-route links, and currently billable fee schedules. |
| `Student` (`transportRouteId`, `busStopId`, `travelMode`, `transportEffectFrom`) | **Current-Year Compatibility Mirror** | Read by Parent/Teacher/Student views, billing, and collection; updated only when a year becomes current. |
| `TransportYearSetup` *(New)* | **Year Workflow Lifecycle** | Tracks `DRAFT -> APPROVED -> ACTIVATED / CANCELLED` per `(schoolId, academicYearId)`. |
| `TransportYearRoute` *(New)* | **Year-Specific Configuration** | Year copy/override of route assignment (`vehicleId`, driver text, capacity, name, routeNumber). |
| `TransportYearStopRoute` *(New)* | **Year-Specific Configuration** | Year-specific stop-to-route links used for upcoming stop checks & activation. |
| `TransportYearBusFeeDraft` *(New)* | **Year-Specific Fee Draft** | Upcoming-year fee templates (`amount`, unconfirmed/confirmed `dueDate`, `status`) isolated from `bus_fees`. |
| `TransportYearAssignment` *(New)* | **Student-Year Assignment & History** | Upcoming/historical per-year assignment (`PROPOSED`, `APPROVED`, `REJECTED`, `ENDED`), snapshot for past reports. |
| `FeeStructure`, `Invoice`, `FeeConcession` | **Financial History** | Immutable financial ledger; carry `academicYearId`, never re-dated/deleted on year change. |

---

## 4. Planned Upcoming-Year Workflow: Reused vs Copied vs Approval-Gated

```
(none) --start--> DRAFT --approve--> APPROVED --makeCurrent--> ACTIVATED
                    |  ^                |
                    |  +--- reopen -----+  (reason required, audited)
                    +-- cancel -> CANCELLED (only from DRAFT; acts as "no setup")
```

- **Reused directly without copying:** `TransportVehicle` (fleet), `BusStop` (stop catalog).
- **Copied into year drafts on `start`:**
  - Active routes -> `TransportYearRoute`
  - Active stop-route links -> `TransportYearStopRoute`
  - Existing bus fees -> `TransportYearBusFeeDraft` with `dueDate = null` (or reference amount preserved, due dates must be explicitly confirmed inside the target year's dates before approval)
  - Currently mapped students who have confirmed eligibility (`StudentAcademicYearEnrollment` with `isDraft = false`, `status IN ('ACTIVE', 'PROMOTED', 'RETAINED')`) -> `TransportYearAssignment` marked `status = 'PROPOSED'`, `source = 'CARRIED'`.
- **Requires explicit Admin Action / Approval:**
  - Confirming each draft fee's `dueDate` (must fall strictly within `targetYear.startDate..endDate`) and `amount`.
  - Approving/rejecting `PROPOSED` student assignments (nothing is ever auto-approved).
  - Final `approve` of `TransportYearSetup` revalidates eligibility (D1–D3), route capacity with sorted `SELECT ... FOR UPDATE` row locks (E1–E5), stop-route links, and unambiguous year mapping of all fee drafts (B1–B2).
- **Year Activation Guard (`makeCurrent` -> `A1–A6`):**
  - No setup / `CANCELLED`: legacy no-op.
  - `DRAFT`: blocks year switch (`ConflictError` / `ValidationError` listing blockers) until approved or cancelled.
  - `APPROVED`: atomically runs `activateTransportYear(schoolId, yearId, tx)` in the same DB transaction: snapshots outgoing year if needed (D4), stamps unambiguous legacy NULL transport invoices/structures and blocks if unresolved `Pending` rows exist (B6/G2), applies year routes & links to live tables, publishes confirmed fee drafts to `bus_fees` WITHOUT creating invoices, mirrors `APPROVED` assignments onto `Student` and clears live fields for all others (D5), and marks `ACTIVATED`.
  - `ACTIVATED`: idempotent no-op.
- **Billing Generation:** Explicit `POST /transport/year/:yearId/generate-invoices` enabled ONLY when `targetYear.isCurrent && setup.status === 'ACTIVATED'`, using year-scoped `syncTransportInvoices(schoolId, studentIds, { academicYearId }, tx)` (G1/B3/B7).

---

## 5. Known Limitations Intentionally Preserved (Section 7 #14)

- `travelMode` (`Pickup & Drop`, `Pickup`, `Drop`) and `transportEffectFrom` do not prorate or alter transport fee amounts (`twoWayAmount` is always billed, stored equal to `oneWayAmount`).
- `student.service.js` direct student create/edit endpoints can still write `transportRouteId` directly and are not modified (out of scope per Section 4.7).
- `RouteStop` and `Student.pickupStopId` remain untouched legacy tables; activation sets `pickupStopId = null`.

---

## 6. Phase 1 Untouched Baseline Results

- **Command (from `d:\sms\backend`):**
  `npx vitest run src/modules/transport/transport.baseline.test.js --no-coverage`
- **Database Target:** Local dummy env (`127.0.0.1:5433/schooltrio_disposable`) with in-memory transactional Prisma harness (zero connection to Railway).
- **Result:** **1 test file passed, 6 tests passed, 0 failed** (duration 1.42s, 58ms test runtime).
