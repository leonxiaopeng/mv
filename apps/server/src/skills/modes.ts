// Skill runtime declarations (creative modes, bundled tools) are read per
// request so a Skill update is visible without restarting the controller.
export async function skillModes(skills:Record<string,any>,skillId:string){
 const skill=skills?.[skillId];
 try{return skill&&typeof skill.runtime==='function'?(await skill.runtime()).modes||[]:[]}catch{return []}
}
