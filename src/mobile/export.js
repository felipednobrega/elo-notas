import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { mobileApi, mobileMediaUrl } from './storage.js';
const filename = value => String(value || 'Nota Elo').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').slice(0, 110);
const base64 = bytes => { let result=''; for(let i=0;i<bytes.length;i+=16384)result+=String.fromCharCode(...bytes.subarray(i,i+16384)); return btoa(result); };
export async function shareMobileFile(name, data, mime = 'application/octet-stream', options = {}) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
  const path='exports/'+Date.now()+'-'+filename(name);
  const file=await Filesystem.writeFile({path,directory:Directory.Cache,data:base64(bytes),recursive:true});
  if(options.email){
    const {EmailComposer}=await import('capacitor-email-composer');
    const path=file.uri.startsWith('file:')?decodeURIComponent(new URL(file.uri).pathname):file.uri;
    try{await EmailComposer.open({to:[options.email],subject:name,body:'Arquivo compartilhado pelo Elo.',isHtml:false,attachments:[{type:'absolute',path,name}]});}catch{throw Error('Não foi possível abrir o e-mail. Configure um aplicativo de e-mail ou use Exportar PDF para compartilhar.');}
  }else await Share.share({title:name,files:[file.uri],dialogTitle:'Salvar ou compartilhar pelo Elo'});
  return file.uri;
}
export async function shareMobileMedia(id,name) {
  const url=await mobileMediaUrl(id);
  if(!url)throw Error('Este anexo ainda não foi baixado neste aparelho. Sincronize para baixá-lo.');
  const response=await fetch(url);if(!response.ok)throw Error('Não foi possível abrir o anexo local.');
  return shareMobileFile(name||'Anexo Elo',await response.arrayBuffer());
}
export async function exportMobileBackup() {
  const data=await mobileApi('/backup');
  return shareMobileFile('Elo-backup-'+new Date().toISOString().slice(0,10)+'.elo-mobile',typeof data==='string'?data:JSON.stringify(data),'application/json');
}
async function completeNote(id) {
  let note=await mobileApi('/notes/'+id),all=[...(note.messages||[])];
  while(all.length<(note.total_messages||0)&&all.length){
    const first=all[0];const next=await mobileApi('/notes/'+id+'?before='+first.sent_at+'&beforeId='+encodeURIComponent(first.id));
    const known=new Set(all.map(m=>m.id));const fresh=(next.messages||[]).filter(m=>!known.has(m.id));if(!fresh.length)break;all=[...fresh,...all];
  }
  return {...note,messages:all};
}
export async function exportMobileNote(id,format='md',options={}) {
  const note=await completeNote(id);
  let text=note.kind==='checklist'?JSON.parse(note.content||'[]').map(i=>'- ['+(i.done?'x':' ')+'] '+i.text).join('\n'):note.kind==='chat'?'':note.content||'';
  for(const m of note.messages)text+='\n\n'+m.sender+' · '+new Date(m.sent_at).toLocaleString('pt-BR')+'\n'+m.body+(m.media_name?'\nAnexo: '+m.media_name:'');
  if(format!=='pdf')return shareMobileFile(filename(note.title)+'.md','# '+note.title+'\n\n'+text+'\n\n'+note.tags.map(t=>'#'+t).join(' '),'text/markdown',options);
  const {jsPDF}=await import('jspdf');const pdf=new jsPDF({unit:'mm',format:'a4'});let y=22;
  const lines=(value,size=11,bold=false)=>{
    const text=String(value||'').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'');
    pdf.setFont('helvetica',bold?'bold':'normal');pdf.setFontSize(size);
    if(!/[^\u0009\u000a\u000d\u0020-\u00ff]/.test(text)){
      for(const line of pdf.splitTextToSize(text,174)){if(y>275){pdf.addPage();y=22;}pdf.text(line,18,y);y+=size*.45+1.4;}
    }else{
      // Browser font shaping preserves emoji and non-Latin scripts in offline PDFs.
      const canvas=document.createElement('canvas');canvas.width=1392;canvas.height=Math.ceil(size*3.6);const ctx=canvas.getContext('2d');
      ctx.font=(bold?'600 ':'400 ')+(size*2.82)+'px system-ui, sans-serif';ctx.fillStyle='#313649';ctx.textBaseline='middle';
      const segmenter=typeof Intl.Segmenter==='function'?new Intl.Segmenter(undefined,{granularity:'grapheme'}):null;
      const render=line=>{if(y>275){pdf.addPage();y=22;}ctx.clearRect(0,0,canvas.width,canvas.height);ctx.fillText(line,0,canvas.height/2);pdf.addImage(canvas.toDataURL('image/png'),'PNG',18,y-size*.36,174,canvas.height/8);y+=size*.45+1.4;};
      for(const paragraph of text.split('\n')){let line='';const segments=segmenter?[...segmenter.segment(paragraph)].map(x=>x.segment):Array.from(paragraph);for(const char of segments){if(line&&ctx.measureText(line+char).width>canvas.width){render(line);line=char;}else line+=char;}render(line);}
    }
    y+=4;
  };
  pdf.setTextColor(102,83,143);lines('elo / suas ideias, aqui',10);pdf.setTextColor(49,54,73);lines(note.title,22,true);lines(text,11);
  const media=[...(note.attachments||[]),...note.messages.filter(m=>m.media_path).map(m=>({id:m.media_path,name:m.media_name,mime:m.media_mime}))];
  for(const item of media){
    if(/^image\/(jpeg|png)$/.test(item.mime)){
      try{const url=await mobileMediaUrl(item.id);if(!url)throw Error();const response=await fetch(url);const blob=await response.blob();if(blob.size>20*1024*1024)throw Error();const data=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=reject;r.readAsDataURL(blob);});const props=pdf.getImageProperties(data);const width=Math.min(174,props.width*.2646),height=Math.min(220,width*props.height/props.width),actualWidth=height*props.width/props.height;if(y+height>270){pdf.addPage();y=22;}pdf.addImage(data,item.mime==='image/png'?'PNG':'JPEG',18,y,actualWidth,height);y+=height+5;lines(item.name,9);}catch{lines('Imagem: '+item.name+' (abra o anexo no aplicativo)',10);}
    }else lines('Anexo: '+item.name+' ('+item.mime+')',10);
  }
  return shareMobileFile(filename(note.title)+'.pdf',pdf.output('arraybuffer'),'application/pdf',options);
}
