// Reusable motion configurations. Project text and media remain in the
// project's uploaded source folder; only generic component choices live here.
export const motionPresets=[
 {id:'opening-title',component:'kinetic-title',description:'开场标题与副标题',props:{text:'',subtitle:''}},
 {id:'speaker-label',component:'lower-third',description:'人物或概念名称条',props:{title:'',text:'',accent:'#5eead4'}},
 {id:'key-number',component:'count-up',description:'关键数字强调',props:{value:0,label:''}},
 {id:'steps',component:'progress-bar',description:'阶段进度与步骤',props:{value:0,max:100,label:''}},
 {id:'code-example',component:'code-block',description:'代码片段展示',props:{code:'',language:'go',filename:''}},
 {id:'closing-point',component:'logo-lockup',description:'结尾观点回收',props:{title:'',tagline:''}},
] as const;
