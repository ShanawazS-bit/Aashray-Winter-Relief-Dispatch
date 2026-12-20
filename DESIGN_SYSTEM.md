# Ashray (आश्रय) — Frontend Design System

## 1. Visual Direction & Layout Shell
- **Aesthetic:** Warm, tactile **Neo-Brutalist** mobile-first PWA designed for high legibility in outdoor/night winter conditions.
- **Strict Anti-Patterns:** No soft drop shadows, no glassmorphism, no purple/blue gradients, no thin 1px gray SaaS cards, no generic floating blobs.
- **Viewport & Desktop Framing:**
  - Design for mobile first (`375px–430px`).
  - On desktop screens (`>= 640px`), center the app inside a `max-w-[430px] mx-auto min-h-dvh` frame with `border-x-2 border-[#0D0D0D]` against a subtle `#2A1814` or `#C24833` outer backdrop.
- **Bilingual Support:** Support `EN / HI` toggle in the TopBar across all citizen and volunteer chrome.

---

## 2. Brand Assets & CSS Rules
Both static files live in `web/public/assets/`:

1. **Logo (`/assets/ashray-logo.png`):**
   - Black Devanagari "आश्रय" wordmark on a white background.
   - Always render with `mix-blend-multiply select-none object-contain h-8 w-auto` inside the `#EDDBBB` TopBar so the white background becomes completely invisible.
   - Never add a pill, box, or border around the logo image.
2. **Illustrated Background (`/assets/app-bg.png`):**
   - Terracotta illustrated hands-with-hearts portrait artwork.
   - Use ONLY on the **Citizen Home Screen** (and Login/Splash screen).
   - Render as a non-scrolling fixed layer constrained to the mobile shell: `fixed inset-0 max-w-[430px] mx-auto overflow-hidden pointer-events-none bg-[#C24833]` with `<img src="/assets/app-bg.png" className="w-full h-full object-cover object-center scale-105" />` (`scale-105` crops out the outer print trim marks).
   - Keep multi-step forms, tracking, and volunteer/coordinator screens on solid `#EFE7D6` / `#C24833` backgrounds for crisp readability.

---

## 3. Color Tokens
Define these in Tailwind config / CSS variables:

| Token | Hex | Usage |
|---|---|---|
| `--bg-terracotta` | `#C24833` | Primary CTA buttons, brand outer bg, high-urgency badges, active report toggles |
| `--bg-terracotta-dark` | `#A63A27` | Primary CTA hover/active state |
| `--surface-cream` | `#EDDBBB` | Cards, TopBar, BottomNav, inputs, modals |
| `--surface-parchment` | `#EFE7D6` | Inner screen canvas for forms, tracking, and volunteer views |
| `--accent-emerald` | `#168A5B` | On-Duty pill, Assigned status bar, Upload Proof CTA, progress stepper, active volunteer tab |
| `--accent-pine` | `#14533C` | Dark green secondary action buttons (Confirm, Take Over Ticket, View Route, inventory `+/-`) |
| `--accent-sand` | `#C89B54` | Supply pickup badges, amber warning/tap tags |
| `--ink-black` | `#0D0D0D` | Primary text, all borders (`2px`), all hard offset shadows |
| `--ink-muted` | `#524C44` | Subtitles, timestamps, placeholder text, disclaimers |
| `--border-dashed` | `#B8B0A0` | Subtle inner dividers & impact share boxes |

---

## 4. Typography
- **Display & UI Sans (English):** `Plus Jakarta Sans` or `Space Grotesk` (weights `500`, `600`, `700`, `800`).
- **Devanagari (Hindi toggle):** `Noto Sans Devanagari` (weights `500`, `700`).
- **Hierarchy:**
  - Hero CTA / Screen Header Box: `20px–22px`, `font-extrabold`, tight tracking (`-0.02em`).
  - Card Title: `16px–17px`, `font-bold`, `#0D0D0D`.
  - Section Label / Eyebrow: `11px–12px`, `font-extrabold uppercase tracking-wider`.
  - Body / Card Subtitle: `13px–14px`, `font-medium`, `#524C44`.
  - Micro-labels / Pill Tags: `11px`, `font-bold`.

---

## 5. Borders, Radius & Tactile Shadows
Every interactive element and card uses crisp black ink borders and hard (zero-blur) shadows:

- **Border:** `border-2 border-[#0D0D0D]` everywhere (cards, buttons, pills, inputs, modals).
- **Border Radius:**
  - Cards & Modals: `rounded-xl` (`12px`)
  - Buttons & Inputs: `rounded-lg` (`8px`)
  - Status Tags / Header Pills: `rounded-full` (or `rounded-md` for compact urgency chips)
- **Hard Offset Shadows:**
  - Card Shadow: `shadow-[4px_4px_0px_#0D0D0D]`
  - Button / Pill Shadow: `shadow-[3px_3px_0px_#0D0D0D]`
  - Small Chip Shadow: `shadow-[2px_2px_0px_#0D0D0D]`
- **Press Physics (Buttons & Tap Cards):**
  - `transition-transform duration-75 active:translate-x-[2px] active:translate-y-[2px] active:shadow-[1px_1px_0px_#0D0D0D]`

---

## 6. Core UI Primitives (`web/src/components/ui/`)

1. **`TopBar`**
   - Sticky top (`h-14`), `bg-[#EDDBBB] border-b-2 border-[#0D0D0D] px-4 flex items-center justify-between`.
   - **Citizen Mode:** Left = Ashray logo image; Right = `EN / HI` pill, `Volunteer Login` pill (`shadow-[2px_2px_0px_#0D0D0D]`), hamburger menu icon.
   - **Volunteer/Staff Mode:** Left = Ashray logo image; Right = green `• ON-DUTY` toggle pill, `BUDDY TEAM` pill, role/status badge, hamburger menu icon.
2. **`DemoBanner`**
   - Slim bar directly under TopBar: `bg-[#EFE7D6] border-b-2 border-[#0D0D0D] py-1.5 px-3 text-center text-xs font-bold`.
   - In local dev mode, include a compact role-switcher dropdown (`public | volunteer | donor | caretaker | coordinator`) so testers can switch `x-dev-role` cleanly.
3. **`BottomNav`**
   - Fixed bottom (`h-16`), `bg-[#EDDBBB] border-t-2 border-[#0D0D0D]`, icon + `11px font-bold` label.
   - **Citizen Tabs (4):** `Home`, `Map`, `Track`, `Helplines`.
   - **Staff Tabs (5):** `Alerts`, `Active`, `Map`, `Shelters`, `Trusted` (active tab uses full solid `#168A5B` or `#14533C` fill with white icon/text).
   - **Caretaker Mode:** Dedicated clean `Incoming Handoffs` view with `Generate Handoff Code` action.
4. **`BrutalCard`**
   - `bg-[#EDDBBB] border-2 border-[#0D0D0D] rounded-xl shadow-[4px_4px_0px_#0D0D0D] p-4`.
5. **`BrutalButton`**
   - Variants:
     - `primary`: `bg-[#C24833] text-white` (or `#0D0D0D` bold text on Hero CTA to match mockup)
     - `success`: `bg-[#168A5B] text-white`
     - `pine`: `bg-[#14533C] text-white`
     - `secondary`: `bg-[#EDDBBB] text-[#0D0D0D]`
   - Minimum tap height: `min-h-[44px]`.
6. **`BrutalInput` & `Stepper`**
   - `bg-[#EDDBBB] border-2 border-[#0D0D0D] rounded-lg px-3 py-2.5 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-[#C24833]`.
   - Numeric steppers (`People Count`, `Quantity`) use square/round `border-2 border-[#0D0D0D]` `-` and `+` buttons flanking a bold centered number.
7. **`SectionHeaderBox` (Centered Title Banner)**
   - Used on form/tracking headers (e.g., `Support Winter Relief`, `Status & Proof`): centered `bg-[#EDDBBB] border-2 border-[#0D0D0D] shadow-[3px_3px_0px_#0D0D0D] px-5 py-1.5 font-extrabold text-lg`.
8. **`BrutalModal` & `BottomSheet`**
   - Darkened backdrop (`bg-black/50`) with a centered `#EDDBBB` brutal card (`border-2 border-[#0D0D0D] shadow-[6px_6px_0px_#0D0D0D]`) and an overlapping top label pill (e.g., `VERIFICATION` on the Mock OTP modal).

---

## 7. Screen-Specific UI Guidelines
- **Citizen Home:** `/assets/app-bg.png` behind opaque `#EDDBBB` cards: Hero CTA card (`Report Someone in the Cold`), single-line impact stats bar, 2x2 icon action grid (`Donate Blanket / Clothes`, `Sponsor a Meal`, `Report Leftover Wedding Food`, `Shelters & Wishlist`), compact `Donor Leaderboard (Opt-In)` card, and bottom emergency notice.
- **3-Step Report Sheet:** Step pill (`STEP 1 OF 3 • CAPTURE SITUATION`) at top.
  - Step 1: Dark camera viewfinder frame with corner brackets, `GPS LOCKED` pill, privacy warning card (`Photograph the surroundings or blankets, not faces.`), large terracotta circular shutter button.
  - Step 2: 2x2 quick-tap grid (`People Count` stepper, `Children / Elderly`, `No Cover`, `Wet Clothes`, plus `Unresponsive` toggle to match backend), landmark textarea, red-bordered `Children / in danger?` helpline box (`1098` / `112`), full-width `SUBMIT REPORT →`.
  - Step 3: Bold bordered `RECEIVED` terracotta stamp card, stacked clickable helpline rows (`1098 • Childline`, `112 • Police`, `108 • Medical`), status card, `TRACK MY REPORT →`.
- **Track & Status:** 3-node horizontal emerald progress stepper (`Received` → `Assigned` → `Resolved`), proof/status card, and share action.
- **Volunteer Alerts & Active Task:**
  - Pre-accept cards show coarse area + distance, urgency/type chip (`URGENCY: HIGH`, `SUPPLY PICKUP`, `FOOD RESCUE`), small coarse map preview, and full-width accept CTA (no exact coordinates or raw photo before accept).
  - Active task unlocks `BLURRED PHOTO` with privacy caption, exact map pin + `NAVIGATE (GOOGLE MAPS)` button, reporter tap pills + landmark, green `UPLOAD PROOF OF DELIVERY` CTA, 6-digit handoff code input (whenever `requiresHandoffCode === true`), and bottom 3-button row (`Declined`, `Not Found`, `Withdraw`).
- **Map Styling:** Use warm muted earth/cream map tiles (CSS filter `sepia(0.25) saturate(0.85) contrast(1.05)` on standard OSM/Leaflet tiles) with custom `#14533C` pickup pins and `#C24833` shelter pins.

---

## 8. Polish & Interaction Rules
- **Loading States:** Use pulsing `#E2D9C5` brutal skeleton blocks with `border-2 border-[#0D0D0D]` instead of bare spinners.
- **Feedback:** Show crisp top-floating brutal toast notifications (`border-2 border-[#0D0D0D] shadow-[3px_3px_0px_#0D0D0D]`) for every API error code (e.g., `TOO_LARGE`, `NOT_APPROVED`, `CODE_WRONG`, `VEHICLE_REQUIRED`) and success action.
- **Icons:** Use `lucide-react` with `strokeWidth={2.25}` so icon line weight matches the `2px` neo-brutalist borders.