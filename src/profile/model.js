export const profileColumns=['id','name','nickname','email','photo','updated_at'];
export const profileSchema="CREATE TABLE IF NOT EXISTS user_profile(id TEXT PRIMARY KEY CHECK(id='local'),name TEXT NOT NULL DEFAULT '',nickname TEXT NOT NULL DEFAULT '',email TEXT NOT NULL DEFAULT '',photo TEXT,updated_at INTEGER NOT NULL);";
export const emptyProfile=()=>({id:'local',name:'',nickname:'',email:'',photo:null,updated_at:0});
export function validateProfile(input){
 if(!input||typeof input!=='object'||Array.isArray(input))throw Error('Perfil inválido.');
 const out={};for(const[key,max]of[['name',80],['nickname',40],['email',254]]){if(typeof input[key]!=='string'||input[key].length>max||/[\u0000-\u001f\u007f]/.test(input[key]))throw Error('Nome, apelido ou e-mail inválido.');out[key]=input[key].trim();}
 if(out.email&&!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(out.email))throw Error('Informe um e-mail válido.');
 out.photo=input.photo??null;if(out.photo!==null&&(typeof out.photo!=='string'||out.photo.length>1500000||!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(out.photo)))throw Error('Use uma foto JPG, PNG ou WebP de até 1 MB.');
 return out;
}
export function displayProfile(profile){return profile?.nickname||profile?.name||'Seu espaço pessoal';}
