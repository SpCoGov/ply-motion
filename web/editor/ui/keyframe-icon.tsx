// The same diamond marks a keyframe on the ruler and on its record button.
export function KeyframeIcon({ size = 14 }: { size?: number }) {
  return <svg className="keyframe-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
    <path d="M8 1.5 14.5 8 8 14.5 1.5 8Z" stroke="currentColor" strokeWidth="1.5" />
  </svg>;
}
