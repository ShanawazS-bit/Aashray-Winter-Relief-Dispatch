import { lazy, Suspense } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { I18nProvider } from './lib/i18n';
import CitizenMap from './pages/CitizenMap';
import Helplines from './pages/Helplines';
import Home from './pages/Home';
import Report from './pages/Report';
import Status from './pages/Status';
import SupportRelief from './pages/SupportRelief';
import Track from './pages/Track';

// Staff screens (Amplify, MapLibre) load on demand; citizens only download the citizen shell.
const Staff = lazy(() => import('./pages/Staff'));
const Volunteer = lazy(() => import('./pages/Volunteer'));
const AcceptConfirm = lazy(() => import('./pages/AcceptConfirm'));
const Run = lazy(() => import('./pages/Run'));
const Coordinator = lazy(() => import('./pages/Coordinator'));
const Caretaker = lazy(() => import('./pages/Caretaker'));
const Donor = lazy(() => import('./pages/Donor'));

export default function App() {
  return (
    <I18nProvider>
      <BrowserRouter>
        <Suspense fallback={<main className="nb-shell" style={{ padding: 24, fontWeight: 700 }}>Loading…</main>}>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/report" element={<Report />} />
            <Route path="/support" element={<SupportRelief />} />
            <Route path="/donate" element={<SupportRelief />} />
            <Route path="/map" element={<CitizenMap />} />
            <Route path="/track" element={<Track />} />
            <Route path="/helplines" element={<Helplines />} />
            <Route path="/status/:reportId" element={<Status />} />
            <Route path="/staff" element={<Staff />} />
            <Route path="/volunteer" element={<Volunteer />} />
            <Route path="/accept/:ticketId" element={<AcceptConfirm />} />
            <Route path="/volunteer/run/:ticketId" element={<Run />} />
            <Route path="/coordinator" element={<Coordinator />} />
            <Route path="/caretaker" element={<Caretaker />} />
            <Route path="/donor" element={<Donor />} />
            <Route path="*" element={<Home />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </I18nProvider>
  );
}
