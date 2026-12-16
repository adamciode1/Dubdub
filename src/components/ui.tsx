import { useEffect, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { X } from 'lucide-react'

type Variant = 'primary' | 'ghost' | 'rec' | 'soft' | 'outline'
const variants: Record<Variant, string> = {
  primary: 'bg-amber text-ink-950 hover:brightness-110 font-semibold',
  rec: 'bg-rec text-white hover:brightness-110 font-semibold',
  ghost: 'text-ink-200 hover:bg-ink-700/60',
  soft: 'bg-ink-700 text-ink-100 hover:bg-ink-600',
  outline: 'border border-ink-600 text-ink-100 hover:bg-ink-700/60',
}

export function Button({
  variant = 'soft',
  size = 'md',
  className = '',
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' | 'lg' }) {
  const sz = size === 'sm' ? 'h-8 px-3 text-sm gap-1.5' : size === 'lg' ? 'h-12 px-6 text-base gap-2' : 'h-10 px-4 text-sm gap-2'
  return (
    <button
      className={`inline-flex items-center justify-center rounded-xl transition disabled:opacity-40 disabled:pointer-events-none select-none ${sz} ${variants[variant]} ${className}`}
      {...rest}
    >
      {children}
    </button>
  )
}

export function IconBtn({ className = '', active, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean }) {
  return (
    <button
      className={`inline-flex h-9 w-9 items-center justify-center rounded-lg transition disabled:opacity-40 ${active ? 'bg-amber/15 text-amber' : 'text-ink-300 hover:bg-ink-700 hover:text-ink-100'} ${className}`}
      {...rest}
    >
      {children}
    </button>
  )
}

export function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; hint?: string }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3 py-1.5 text-sm" title={hint}>
      <span className="text-ink-200">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative h-5 w-9 shrink-0 rounded-full transition ${checked ? 'bg-amber' : 'bg-ink-600'}`}
      >
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition ${checked ? 'left-[18px]' : 'left-0.5'}`} />
      </button>
    </label>
  )
}

export function Slider({
  label,
  value,
  min,
  max,
  step = 0.01,
  onChange,
  format,
  onCommit,
}: {
  label: ReactNode
  value: number
  min: number
  max: number
  step?: number
  onChange: (v: number) => void
  onCommit?: () => void
  format?: (v: number) => string
}) {
  return (
    <label className="block py-1 text-sm">
      <div className="mb-1 flex justify-between text-ink-300">
        <span>{label}</span>
        <span className="tc text-ink-100">{format ? format(value) : value}</span>
      </div>
      <input
        type="range"
        className="w-full"
        min={min}
        max={max}
        step={step}
        value={value}
        onPointerDown={onCommit}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  )
}

export function Progress({ value, className = '', tone = 'amber' }: { value: number; className?: string; tone?: 'amber' | 'take' | 'rec' }) {
  const c = tone === 'take' ? 'bg-take' : tone === 'rec' ? 'bg-rec' : 'bg-amber'
  return (
    <div className={`h-1.5 overflow-hidden rounded-full bg-ink-700 ${className}`}>
      <div className={`h-full rounded-full transition-[width] duration-200 ${c}`} style={{ width: `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%` }} />
    </div>
  )
}

export function Modal({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title?: ReactNode; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [open, onClose])
  if (!open) return null
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 backdrop-blur-sm" onMouseDown={onClose}>
      <div
        className={`panel fade-in max-h-[92vh] w-full overflow-y-auto p-5 shadow-2xl ${wide ? 'max-w-5xl' : 'max-w-lg'}`}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-start justify-between gap-4">
          <h2 className="text-xl font-bold">{title}</h2>
          <IconBtn onClick={onClose} aria-label="Close">
            <X size={18} />
          </IconBtn>
        </div>
        {children}
      </div>
    </div>
  )
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="tc rounded border border-ink-600 bg-ink-800 px-1.5 py-0.5 text-[11px] text-ink-300">{children}</kbd>
}

export function Empty({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
      <div className="text-ink-500">{icon}</div>
      <h3 className="text-lg font-semibold">{title}</h3>
      <div className="max-w-md text-sm text-ink-300">{children}</div>
    </div>
  )
}
