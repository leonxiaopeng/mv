const capabilityLabels:Record<string,string>={workflow:'流程规范',visual_design:'视觉设计',storyboard:'分镜规范',asset_guidance:'素材指导',motion_recipes:'动效配方',sound_design:'声音设计',native_editor:'原生编辑器'};

// What the selected preset can really do: the Skill manifest and the planner's
// checks. A missing capability is shown as missing, never hidden.
export function CapabilityPanel({project,preset,report}:{project:any;preset:any;report:any}){
 const manifest=report?.manifest;
 const checks=report?.checks||[];
 return <section className="panel capability-panel">
  <span className="eyebrow">CAPABILITIES</span><h3>Agent · Skill · 可用能力</h3>
  <p><strong>Agent</strong> {project.config?.production?.agent||project.config?.storyboard?.agent||'—'} · {preset?.builtin?<span><strong>方式</strong> 平台内置流程（LLM + 平台能力，不使用 Skill）</span>:<span><strong>Skill</strong> {report?.skillId||preset?.skillId}</span>}</p>
  {preset?.guidance?.length?<ul className="guidance">{preset.guidance.map((line:string)=><li key={line}>{line}</li>)}</ul>:null}
  {manifest?<div className="capability-list">
   {Object.entries(manifest.capabilities||{}).map(([key,value]:any)=><div key={key} className={'capability '+(value.available?'ok':'fail')}>
    <strong>{capabilityLabels[key]||key}</strong><span>{value.available?'可用':'不可用'}</span>
    <small>{value.detail}{value.count?` · ${value.count} 项`:''}</small>
    {value.available&&value.sources?.length?<details><summary>来源文件</summary><code>{value.sources.slice(0,8).join('\n')}</code></details>:null}
   </div>)}
  </div>:<p className="muted">能力清单尚未生成。</p>}
  {report?.motionSkill&&<p className="muted">动效资源：{report.motionSkill.name} {report.motionSkill.version}</p>}
  {checks.filter((check:any)=>!check.ok&&!check.id.startsWith('optional:')).length>0&&<details open><summary className="fail">未通过的能力检查</summary>{checks.filter((check:any)=>!check.ok&&!check.id.startsWith('optional:')).map((check:any)=><p key={check.id} className="fail">{check.id} · {check.detail}</p>)}</details>}
  {manifest?.requiresRevalidation&&<p className="fail">Skill 已升级（原 {manifest.upgradedFrom}），需重新验证兼容性。</p>}
 </section>;
}
