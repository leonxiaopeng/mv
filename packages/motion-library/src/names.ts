// Plain data (no JSX) so the timeline compiler, the renderer and tests can all
// share one list of available motion components without importing React.
export const motionComponentNames=['kinetic-title','lower-third','count-up','caption-stack','progress-bar','bar-chart','code-block','terminal-type','logo-lockup','callout-badge'] as const;
export type MotionComponentName=typeof motionComponentNames[number];

export const motionComponentProps:Record<MotionComponentName,string[]>={
 'kinetic-title':['text','subtitle'],
 'lower-third':['title','text','accent'],
 'count-up':['value','label','prefix','suffix'],
 'caption-stack':['lines'],
 'progress-bar':['value','max','label','unit'],
 'bar-chart':['data','title','unit','max'],
 'code-block':['code','language','filename','highlightLines','fontSize'],
 'terminal-type':['lines','prompt'],
 'logo-lockup':['title','tagline'],
 'callout-badge':['text','accent'],
};
