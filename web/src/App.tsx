import { lazy, Suspense } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { AUTH_MODE } from './lib/config';
import Report from './pages/Report';
import Status from './pages/Status';

// Staff screens (Amplify, MapLibre) load on demand; citizens only download the report flow.
const Staff = lazy(() => import('./pages/Staff'));
const Volunteer = lazy(() => import('./pages/Volunteer'));
const AcceptConfirm = lazy(() => import('./pages/AcceptConfirm'));
const Run = lazy(() => import('./pages/Run'));
const Coordinator = lazy(() => import('./pages/Coordinator'));
const Caretaker = lazy(() => import('./pages/Caretaker'));
const Donor = lazy(() => import('./pages/Donor'));

export default function App() {
  return (
    <BrowserRouter>
      {AUTH_MODE === 'dev' && <div className="devbar">DEV MODE · local in-memory API · all data is fake</div>}
      <Suspense fallback={<main className="page">Loading…</main>}>
      <Routes>
        <Route path="/" element={<Report />} />
        <Route path="/status/:reportId" element={<Status />} />
        <Route path="/staff" element={<Staff />} />
        <Route path="/volunteer" element={<Volunteer />} />
        <Route path="/accept/:ticketId" element={<AcceptConfirm />} />
        <Route path="/volunteer/run/:ticketId" element={<Run />} />
        <Route path="/coordinator" element={<Coordinator />} />
        <Route path="/caretaker" element={<Caretaker />} />
        <Route path="/donor" element={<Donor />} />
        <Route path="*" element={<Report />} />
      </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
