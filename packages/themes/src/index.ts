// Design tokens shared by the studio renderer and the web workbench. The
// timeline only names a theme; fonts, colors and subtitle defaults live here so
// a project folder never carries styling code.
export interface ThemeTokens {
  id:string;
  name:string;
  colors:{background:string;surface:string;text:string;muted:string;accent:string;accentAlt:string;codeBackground:string;codeText:string};
  fonts:{heading:string;body:string;mono:string};
  subtitle:{fontSize:number;color:string;background:string;bottom:number;maxWidth:number;radius:number;padding:string};
  camera?:{background:string;foreground:string;accent:string};
}

const sans='"Noto Sans SC", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
const mono='"JetBrains Mono", "SF Mono", Menlo, Consolas, monospace';

export const themes:Record<string,ThemeTokens>={
 studio:{
  id:'studio',name:'Studio Dark',
  colors:{background:'#10141c',surface:'#182233',text:'#f2f5fa',muted:'#8b98ab',accent:'#5ee0c0',accentAlt:'#ffb35c',codeBackground:'#0b0f16',codeText:'#dfe7f1'},
  fonts:{heading:sans,body:sans,mono},
  subtitle:{fontSize:40,color:'#ffffff',background:'rgba(8,12,20,0.62)',bottom:72,maxWidth:1500,radius:12,padding:'10px 24px'},
 },
 paper:{
  id:'paper',name:'Paper Light',
  colors:{background:'#f6f2ea',surface:'#ffffff',text:'#1d1a16',muted:'#6f665a',accent:'#b1401f',accentAlt:'#1d6f62',codeBackground:'#efe9df',codeText:'#26221d'},
  fonts:{heading:'"Songti SC", "Noto Serif SC", Georgia, serif',body:sans,mono},
  subtitle:{fontSize:38,color:'#1d1a16',background:'rgba(255,255,255,0.82)',bottom:64,maxWidth:1500,radius:8,padding:'8px 20px'},
 },
 'ink-press':{
  id:'ink-press',name:'Ink Press',
  colors:{background:'#0d0d0f',surface:'#17171b',text:'#f4f1ea',muted:'#9c9890',accent:'#e8c46a',accentAlt:'#8fb9ff',codeBackground:'#141418',codeText:'#ece7dd'},
  fonts:{heading:'"Playfair Display", "Songti SC", Georgia, serif',body:sans,mono},
  subtitle:{fontSize:36,color:'#f4f1ea',background:'rgba(13,13,15,0.72)',bottom:60,maxWidth:1440,radius:4,padding:'6px 18px'},
 },
};

export const defaultThemeId='studio';

export function resolveTheme(id?:string,overrides?:Record<string,unknown>):ThemeTokens{
 const base=themes[id||defaultThemeId]||themes[defaultThemeId];
 if(!overrides)return base;
 return {
  ...base,
  ...overrides,
  colors:{...base.colors,...((overrides.colors as any)||{})},
  fonts:{...base.fonts,...((overrides.fonts as any)||{})},
  subtitle:{...base.subtitle,...((overrides.subtitle as any)||{})},
 } as ThemeTokens;
}

export function themeIds(){return Object.keys(themes)}
