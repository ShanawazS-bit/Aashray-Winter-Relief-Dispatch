import { useEffect, useState } from 'react';
import { errorText, type StockItem } from '../lib/api';
import { BrutalButton, MinusIcon, PlusIcon } from './ui';

const UNIT: Record<StockItem['type'], string> = {
  shelter_bed: 'Free beds',
  blanket_bundle: 'Blankets',
  meal_point: 'Portions it can take',
};
const MAX_STOCK = 990; // the server's limit

/** One row per item: count with a stepper, open or closed, saved to the server (never only on screen). */
export function StockEditor({
  items,
  save,
  onDone,
}: {
  items: StockItem[];
  save: (itemId: string, available: number, active: boolean) => Promise<unknown>;
  onDone: (msg: string, tone: 'success' | 'error') => void;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {items.map((i) => (
        <StockRow key={i.itemId} item={i} save={save} onDone={onDone} />
      ))}
    </div>
  );
}

function StockRow({ item, save, onDone }: { item: StockItem; save: (itemId: string, available: number, active: boolean) => Promise<unknown>; onDone: (msg: string, tone: 'success' | 'error') => void }) {
  const isOpen = item.active !== false;
  const [count, setCount] = useState(item.available);
  const [open, setOpen] = useState(isOpen);
  const [busy, setBusy] = useState(false);
  // When the server's numbers change (a run took a bed, another person saved), show them.
  const dirty = count !== item.available || open !== isOpen;
  useEffect(() => {
    if (!busy) {
      setCount(item.available);
      setOpen(isOpen);
    }
  }, [item.available, isOpen]); // only when the server's values change

  async function submit() {
    setBusy(true);
    try {
      await save(item.itemId, count, open);
      onDone(`${item.name}: saved.`, 'success');
    } catch (e) {
      onDone(errorText(e), 'error');
    } finally {
      setBusy(false);
    }
  }

  const label = UNIT[item.type];
  return (
    <div style={{ border: '2px solid #0D0D0D', borderRadius: 10, padding: '10px 12px', background: '#EDDBBB' }}>
      <div style={{ fontWeight: 800, fontSize: 14 }}>{item.name}</div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 6 }}>
        <span style={{ fontSize: 15, fontWeight: 800 }} aria-live="polite">
          {label}: {count}
        </span>
        <div className="nb-stepper-controls">
          {[
            { d: -1, icon: <MinusIcon size={16} />, aria: `Decrease ${label.toLowerCase()}` },
            { d: 1, icon: <PlusIcon size={16} />, aria: `Increase ${label.toLowerCase()}` },
          ].map((b) => (
            <button
              key={b.d}
              type="button"
              className="nb-stepper-btn"
              aria-label={`${b.aria} at ${item.name}`}
              disabled={busy || count + b.d < 0 || count + b.d > MAX_STOCK}
              onClick={() => setCount((c) => c + b.d)}
              style={{ width: 38, height: 38, minHeight: 38, background: 'var(--accent-pine)', color: '#FFFFFF' }}
            >
              {b.icon}
            </button>
          ))}
        </div>
      </div>
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, fontWeight: 700, fontSize: 13 }}>
        <input type="checkbox" checked={open} disabled={busy} onChange={(e) => setOpen(e.target.checked)} />
        Open tonight (closed places get no runs)
      </label>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 8 }}>
        <span className="nb-muted" style={{ fontSize: 12 }}>
          Last confirmed {new Date(item.lastConfirmed).toLocaleTimeString()}
        </span>
        <BrutalButton variant={dirty ? 'primary' : 'secondary'} disabled={busy} onClick={() => void submit()}>
          {busy ? 'Saving…' : dirty ? 'Save' : 'Confirm count'}
        </BrutalButton>
      </div>
    </div>
  );
}
