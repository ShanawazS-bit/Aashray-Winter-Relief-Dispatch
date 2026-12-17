import type {
  ButtonHTMLAttributes,
  HTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from 'react';
import { CloseIcon, MinusIcon, PlusIcon } from './Icons';

export function BrutalCard({
  children,
  variant = 'cream',
  className = '',
  ...props
}: HTMLAttributes<HTMLDivElement> & { variant?: 'cream' | 'parchment' | 'dashed' }) {
  const v = variant === 'parchment' ? 'nb-card--parchment' : variant === 'dashed' ? 'nb-card--dashed' : '';
  return (
    <div className={`nb-card ${v} ${className}`.trim()} {...props}>
      {children}
    </div>
  );
}

export type BrutalButtonVariant = 'primary' | 'success' | 'pine' | 'secondary' | 'danger';

export function BrutalButton({
  children,
  variant = 'primary',
  fullWidth = false,
  className = '',
  type = 'button',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: BrutalButtonVariant; fullWidth?: boolean }) {
  const cls = ['nb-btn', `nb-btn--${variant}`, fullWidth ? 'nb-btn--full' : '', className].filter(Boolean).join(' ');
  return (
    <button type={type} className={cls} {...props}>
      {children}
    </button>
  );
}

export function BrutalInput({
  label,
  error,
  className = '',
  id,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label?: string; error?: string }) {
  return (
    <label style={{ display: 'block', margin: '0.5rem 0', fontWeight: 700, fontSize: 13 }}>
      {label && <span>{label}</span>}
      <input id={id} className={className} {...props} />
      {error && (
        <span className="error" style={{ display: 'block', fontSize: 12, marginTop: 4 }}>
          {error}
        </span>
      )}
    </label>
  );
}

export function BrutalTextarea({
  label,
  error,
  className = '',
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { label?: string; error?: string }) {
  return (
    <label style={{ display: 'block', margin: '0.5rem 0', fontWeight: 700, fontSize: 13 }}>
      {label && <span>{label}</span>}
      <textarea className={className} {...props} />
      {error && (
        <span className="error" style={{ display: 'block', fontSize: 12, marginTop: 4 }}>
          {error}
        </span>
      )}
    </label>
  );
}

export function BrutalSelect({
  label,
  children,
  className = '',
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & { label?: string }) {
  return (
    <label style={{ display: 'block', margin: '0.5rem 0', fontWeight: 700, fontSize: 13 }}>
      {label && <span>{label}</span>}
      <select className={className} {...props}>
        {children}
      </select>
    </label>
  );
}

export interface BrutalStepperProps {
  label: string;
  value: number;
  min?: number;
  max?: number;
  onChange: (next: number) => void;
  decrementLabel?: string;
  incrementLabel?: string;
}

export function BrutalStepper({
  label,
  value,
  min = 1,
  max = 20,
  onChange,
  decrementLabel = 'Decrease',
  incrementLabel = 'Increase',
}: BrutalStepperProps) {
  return (
    <div className="nb-stepper" role="group" aria-label={label}>
      <span style={{ fontWeight: 700, fontSize: 14 }}>{label}</span>
      <div className="nb-stepper-controls">
        <button
          type="button"
          className="nb-stepper-btn"
          aria-label={decrementLabel}
          disabled={value <= min}
          onClick={() => onChange(Math.max(min, value - 1))}
        >
          <MinusIcon />
        </button>
        <output className="nb-stepper-val" aria-live="polite">
          {value}
        </output>
        <button
          type="button"
          className="nb-stepper-btn"
          aria-label={incrementLabel}
          disabled={value >= max}
          onClick={() => onChange(Math.min(max, value + 1))}
        >
          <PlusIcon />
        </button>
      </div>
    </div>
  );
}

export function SectionHeaderBox({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div style={{ textAlign: 'center', margin: '8px 0 14px' }}>
      <h1 className={`nb-section-header ${className}`.trim()}>{children}</h1>
    </div>
  );
}

export interface BrutalModalProps {
  open: boolean;
  onClose: () => void;
  badge?: string;
  title?: string;
  children: ReactNode;
}

export function BrutalModal({ open, onClose, badge, title, children }: BrutalModalProps) {
  if (!open) return null;
  return (
    <div className="nb-backdrop" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="nb-modal" onClick={(e) => e.stopPropagation()}>
        {badge && <span className="nb-modal-badge">{badge}</span>}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8 }}>
          {title ? <h2 style={{ margin: 0 }}>{title}</h2> : <span />}
          <button
            type="button"
            className="nb-pill"
            aria-label="Close modal"
            style={{ padding: '4px 6px', minHeight: 32 }}
            onClick={onClose}
          >
            <CloseIcon size={16} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
}

export function BottomSheet({ open, onClose, title, children }: BottomSheetProps) {
  if (!open) return null;
  return (
    <div className="nb-backdrop nb-backdrop--sheet" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="nb-sheet" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          {title ? <h2 style={{ margin: 0 }}>{title}</h2> : <span />}
          <button
            type="button"
            className="nb-pill"
            aria-label="Close sheet"
            style={{ padding: '4px 6px', minHeight: 32 }}
            onClick={onClose}
          >
            <CloseIcon size={16} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function BrutalSkeleton({ height = 80, className = '' }: { height?: number | string; className?: string }) {
  return <div className={`nb-skeleton ${className}`.trim()} style={{ height }} aria-hidden="true" />;
}

export interface BrutalToastProps {
  message: string | null;
  tone?: 'error' | 'success' | 'neutral';
  onDismiss?: () => void;
}

export function BrutalToast({ message, tone = 'neutral', onDismiss }: BrutalToastProps) {
  if (!message) return null;
  const toneClass = tone === 'error' ? 'nb-toast--error' : tone === 'success' ? 'nb-toast--success' : '';
  return (
    <div className={`nb-toast ${toneClass}`.trim()} role={tone === 'error' ? 'alert' : 'status'}>
      <span>{message}</span>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          style={{ background: 'transparent', border: 0, boxShadow: 'none', color: 'inherit', minHeight: 'auto', padding: 0, margin: 0 }}
        >
          <CloseIcon size={16} />
        </button>
      )}
    </div>
  );
}
