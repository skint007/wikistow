// A plugin frame's one inline script (`frames.ts`), on its own: the phone's
// reader names it by its hash in its policy (`FRAME_BOOT_HASH` in
// `apps/mobile/src/reader.ts`), whose test reads it from here.

/**
 * The frame's bootstrap: load the runtime the page gives, once. Its text is
 * exact: the reader's policy allows it by its hash (`FRAME_BOOT_HASH` in the reader).
 */
export const FRAME_BOOT =
  "addEventListener('message',function l(e){if(e.source!==parent||!e.data||e.data.type!=='load')return;removeEventListener('message',l);import(URL.createObjectURL(new Blob([String(e.data.runtime)],{type:'text/javascript'}))).catch(function(r){parent.postMessage({type:'startFailed',message:String(r&&r.message||r)},'*')})});parent.postMessage({type:'boot'},'*');";
