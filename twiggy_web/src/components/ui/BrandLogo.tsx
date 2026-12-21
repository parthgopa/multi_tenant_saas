export function BrandLogo({ compact = false, subtitle }: { compact?: boolean; subtitle?: string }) {
  return (
    <span className="inline-flex items-center gap-2.5 select-none">
      <img
        src="/images/twiggy_logo.png"
        alt="Twiggy Genie"
        className="h-8.5 w-8.5 shrink-0 rounded-xl object-cover shadow-sm ring-1 ring-primary/15"
      />
      {!compact && (
        <span className="flex flex-col leading-none">
          <span className="font-display text-[19px] font-semibold tracking-tight text-on-surface">
            Twiggy <span className="text-primary">Genie</span>
          </span>
          {subtitle && (
            <span className="mt-0.5 text-[10px] font-medium uppercase tracking-[0.12em] text-on-surface-muted">
              {subtitle}
            </span>
          )}
        </span>
      )}
    </span>
  )
}
