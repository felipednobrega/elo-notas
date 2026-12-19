import React,{useState} from 'react';
import{Mail,Loader2}from'lucide-react';

export default function EmailNoteButton({noteId,save,toast,disabled}){
 const[busy,setBusy]=useState(false);
 return <button className="secondary" disabled={disabled||busy} onClick={async()=>{setBusy(true);try{await save();const{mobileApi}=await import('../mobile/storage.js');const profile=await mobileApi('/profile');const recipient=window.prompt('Para qual e-mail deseja enviar o PDF?',profile.email||'');if(recipient===null)return;const email=recipient.trim();if(email.length>254||!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email))throw Error('Informe um e-mail válido.');const{exportMobileNote}=await import('../mobile/export.js');await exportMobileNote(noteId,'pdf',{email});}catch(error){toast(error.message);}finally{setBusy(false);}}}>{busy?<Loader2 size={15} className="spin"/>:<Mail size={15}/>}E-mail</button>;
}
