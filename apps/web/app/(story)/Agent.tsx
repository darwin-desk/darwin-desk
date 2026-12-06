// Characters from design/karakterler/*.svg; motion classes and keyframes live in story.css.
export type AgentKind = "scout" | "tracker" | "control" | "inspector" | "visitor" | "ghost" | "newborn";

type Look = Exclude<AgentKind, "ghost" | "newborn">;

// [body, dark part, blink delay in s]
const LOOKS: Record<Look, [string, string, number]> = {
  scout: ["#2FB39A", "#13715F", 0],
  tracker: ["#E0A43A", "#9A6A12", 1.3],
  control: ["#E5645A", "#A8392F", 0],
  inspector: ["#4F6FE0", "#2C47A8", 2.1],
  visitor: ["#9B87E8", "#6550B8", 0.7],
};

const HIGHLIGHT = "M22 14.5h15l-4.5 4H17.5z";
const INK = "#0F2623";

// Decorative: the stage prints each agent's role and ENS name as text next to it.
export function Agent({ kind, size }: { kind: AgentKind; size: number }) {
  if (kind === "ghost") {
    return (
      <svg className="dd-agent a-floaty" viewBox="0 0 64 64" width={size} height={size} aria-hidden="true">
        <path d="M22 12h20l12 10v32l-5.5-5-5.5 5-5.5-5-5.5 5-5.5-5-5.5 5-5.5-5-5.5 5V22z" fill="#B9C4C0" opacity={0.85} />
        <path d={HIGHLIGHT} fill="#FFFFFF" opacity={0.25} />
        <path d="M21.5 29l6 6M27.5 29l-6 6M36.5 29l6 6M42.5 29l-6 6" fill="none" stroke="#4D6762" strokeWidth={1.8} strokeLinecap="square" />
        <path d="M29.5 41h5" fill="none" stroke="#4D6762" strokeWidth={1.6} strokeLinecap="square" />
      </svg>
    );
  }

  // flow-g1 is born from the Tracker: same body, hue-shifted (the mutation), with a G1 badge.
  const look: Look = kind === "newborn" ? "tracker" : kind;
  const [body, dark, blink] = LOOKS[look];

  return (
    <svg className={kind === "newborn" ? "dd-agent a-hop" : "dd-agent"} viewBox="0 0 64 64" width={size} height={size} aria-hidden="true">
      <g className={look === "control" ? "a-wob" : "a-breathe"}>
        {look === "scout" && (
          <>
            <path className="a-sig" d="M32 -1.5l6 6-6 6-6-6z" fill="none" stroke={body} strokeWidth={1.3} />
            <g className="a-tilt">
              <path d="M32 13V7" fill="none" stroke={dark} strokeWidth={2.2} strokeLinecap="square" />
              <path d="M32 1.5l3 3-3 3-3-3z" fill={body} />
            </g>
          </>
        )}
        {look === "tracker" && <path d="M29 13l9-9v10z" fill={dark} />}
        {look === "visitor" && <rect x={49} y={26} width={9} height={17} rx={1.5} fill={dark} />}
        <path d="M19 48h9v8h-9z" fill={dark} />
        <path d="M36 48h9v8h-9z" fill={dark} />
        <path d="M22 12h20l12 10v22l-6 8H16l-6-8V22z" fill={body} />
        <path d={HIGHLIGHT} fill="#FFFFFF" opacity={0.25} />
        <g className={look === "inspector" ? "a-look" : undefined}>
          <g className="a-blink" style={{ animationDelay: `${blink}s` }}>
            <rect x={21.5} y={28} width={6} height={7} rx={0.8} fill={INK} />
            <rect x={36.5} y={28} width={6} height={7} rx={0.8} fill={INK} />
            <rect x={24} y={29.2} width={2} height={2} fill="#FFFFFF" />
            <rect x={39} y={29.2} width={2} height={2} fill="#FFFFFF" />
          </g>
        </g>
        <path d="M29 40.5h6" fill="none" stroke={INK} strokeWidth={1.6} strokeLinecap="square" />
        {look === "tracker" && (
          <g className="a-sway">
            <path d="M19 45l3.25-3 3.25 3 3.25-3 3.25 3 3.25-3 3.25 3 3.25-3 3.25 3" fill="none" stroke={dark} strokeWidth={2} />
          </g>
        )}
        {look === "control" && (
          <>
            <g transform="translate(0 -4)">
              <path d="M30 2h4v5l5 7.5H25L30 7z" fill="#FFFFFF" stroke="#CFDDD7" strokeWidth={0.6} />
              <path d="M27.3 11h9.4l1.9 3.5H25.4z" fill="#C93F33" />
              <rect className="a-bub" x={31} y={8.5} width={2} height={2} fill={body} />
            </g>
            <path className="a-drop" d="M49 18l2.8 5.2L49 26l-2.8-2.8z" fill="#7FB8F0" />
          </>
        )}
        {look === "inspector" && (
          <>
            <path d="M32 39l6 6-6 6-6-6z" fill="#FFFFFF" />
            <path d="M29.3 45l2 2 3.5-4" fill="none" stroke={dark} strokeWidth={1.8} strokeLinecap="square" />
          </>
        )}
        {look === "visitor" && <rect className="a-wave" x={5} y={25} width={5} height={12} rx={1} fill={body} />}
      </g>
      {kind === "newborn" && (
        <g>
          <rect x={42} y={1} width={19} height={12} rx={3} fill="#FFFFFF" stroke="#CFDDD7" strokeWidth={0.8} />
          <text x={51.5} y={9.6} textAnchor="middle" fontSize={8} fontWeight={500} fill={INK} style={{ fontFamily: "var(--dd-font-mono)" }}>
            G1
          </text>
        </g>
      )}
    </svg>
  );
}
