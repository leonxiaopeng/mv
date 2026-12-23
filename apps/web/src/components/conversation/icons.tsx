// Inline 24px stroke icons for the conversation workbench. Geometry follows
// LoopForge's HarnessIcon vocabulary (MIT, Copyright (C) 2026 Tencent).

type IconProps = {size?: number; className?: string};
const Svg = ({children, size = 15, className}: IconProps & {children: any}) => (
 <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);

const paths: Record<string, {render: (props: IconProps) => any; spin?: boolean}> = {
 thinking: {render: (p) => <Svg {...p}><path d="M9 18h6"/><path d="M10 21h4"/><path d="M12 3a6 6 0 0 0-4 10.5c.6.6 1 1.4 1 2.5h6c0-1.1.4-1.9 1-2.5A6 6 0 0 0 12 3z"/></Svg>},
 command: {render: (p) => <Svg {...p}><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3"/><path d="M13 15h4"/></Svg>},
 read: {render: (p) => <Svg {...p}><path d="M4 5a2 2 0 0 1 2-2h12v18H6a2 2 0 0 1-2-2z"/><path d="M8 7h6"/><path d="M8 11h6"/></Svg>},
 edit: {render: (p) => <Svg {...p}><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></Svg>},
 search: {render: (p) => <Svg {...p}><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></Svg>},
 web: {render: (p) => <Svg {...p}><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c3 3 3 15 0 18"/><path d="M12 3c-3 3-3 15 0 18"/></Svg>},
 plan: {render: (p) => <Svg {...p}><path d="M8 6h13"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M3 6h.01"/><path d="M3 12h.01"/><path d="M3 18h.01"/></Svg>},
 image: {render: (p) => <Svg {...p}><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-8 9"/></Svg>},
 tool: {render: (p) => <Svg {...p}><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.8 2.8-2.8-2.8z"/></Svg>},
 error: {render: (p) => <Svg {...p}><path d="M12 3l10 18H2z"/><path d="M12 10v5"/><path d="M12 18h.01"/></Svg>},
 alert: {render: (p) => <Svg {...p}><circle cx="12" cy="12" r="9"/><path d="M12 8v5"/><path d="M12 16h.01"/></Svg>},
 chevron: {render: (p) => <Svg {...p}><path d="M9 6l6 6-6 6"/></Svg>},
 check: {render: (p) => <Svg {...p}><path d="M5 12l5 5 9-10"/></Svg>},
 copy: {render: (p) => <Svg {...p}><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/></Svg>},
 close: {render: (p) => <Svg {...p}><path d="M6 6l12 12"/><path d="M18 6L6 18"/></Svg>},
 send: {render: (p) => <Svg {...p}><path d="M12 19V5"/><path d="M6 11l6-6 6 6"/></Svg>},
 stop: {render: (p) => <Svg {...p}><rect x="7" y="7" width="10" height="10" rx="1.5"/></Svg>},
 spinner: {spin: true, render: (p) => <Svg {...p}><path d="M12 3a9 9 0 1 0 9 9"/></Svg>},
 doc: {render: (p) => <Svg {...p}><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/><path d="M9 12h6"/><path d="M9 16h6"/></Svg>},
 user: {render: (p) => <Svg {...p}><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/></Svg>},
 queue: {render: (p) => <Svg {...p}><path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h10"/></Svg>},
 branch: {render: (p) => <Svg {...p}><circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="9" r="2"/><path d="M6 7v10"/><path d="M6 12c6 0 12-1 12-1"/></Svg>},
 clock: {render: (p) => <Svg {...p}><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></Svg>},
 terminal: {render: (p) => <Svg {...p}><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3"/><path d="M13 15h4"/></Svg>},
 refresh: {render: (p) => <Svg {...p}><path d="M20 11a8 8 0 1 0-2 6"/><path d="M20 4v7h-7"/></Svg>},
};

export function Icon({name, size = 15, className}: {name: string; size?: number; className?: string}) {
 const entry = paths[name] || paths.tool;
 const spinClass = entry.spin ? 'cw-icon-spin' : '';
 return entry.render({size, className: [className, spinClass].filter(Boolean).join(' ') || undefined});
}
