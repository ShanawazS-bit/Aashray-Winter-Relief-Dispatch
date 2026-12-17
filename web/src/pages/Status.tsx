import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { findMyReport, flushQueue, isPending } from '../lib/reports';
import { LangToggle, useT } from '../lib/i18n';
import { EmergencyBanner } from './Report';

interface View {
  state: 'Received' | 'Assigned' | 'Resolved';
  message: string;
  emergencyNumber: string;
}

const STEPS: View['state'][] = ['Received', 'Assigned', 'Resolved'];

export default function Status() {
  const { reportId = '' } = useParams();
  const [view, setView] = useState<View | null>(null);
  const [pending, setPending] = useState(false);
  const [missing, setMissing] = useState(false);
  const mine = findMyReport(reportId);
  const t = useT();

  useEffect(() => {
    let stop = false;
    async function poll() {
      if (!mine) return setMissing(true);
      const p = await isPending(reportId);
      setPending(p);
      if (p) {
        void flushQueue();
        return;
      }
      try {
        const v = await api<View>('GET', `/reports/${reportId}/status`, undefined, { auth: false, headers: { 'x-status-token': mine.statusToken } });
        if (!stop) setView(v);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) setMissing(true);
      }
    }
    void poll();
    const t = setInterval(poll, 10_000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [reportId, mine]);

  const idx = view ? STEPS.indexOf(view.state) : -1;
  return (
    <main className="page">
      <EmergencyBanner />
      <LangToggle />
      <h1>{t('Your report')}</h1>
      {missing && !pending && <p className="error">{t('We could not find this report on this device.')}</p>}
      {pending && <p className="warn">{t('Saved on your phone. It will send automatically when you are back online.')}</p>}
      <ol className="steps">
        {STEPS.map((s, i) => (
          <li key={s} className={i <= idx ? 'done' : ''}>
            {t(s)}
          </li>
        ))}
      </ol>
      {view && <p className="lead">{t(view.message)}</p>}
      <p className="hint">{t('You will not see who is helping or where. That keeps everyone safe.')}</p>
      <Link to="/">{t('Back')}</Link>
    </main>
  );
}
