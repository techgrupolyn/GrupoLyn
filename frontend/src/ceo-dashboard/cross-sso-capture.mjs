// This entry runs before modules that may start network/auth requests.
export function captureCrossSso(host){
 const query=new URLSearchParams(host.location.search);if(!query.has('lyn_access'))return null;
 const code=query.get('lyn_access');query.delete('lyn_access');query.delete('lyn_source');
 const text=query.toString(),clean=host.location.pathname+(text?'?'+text:'')+host.location.hash;
 host.history.replaceState(null,'',clean);return{code,clean};
}
export const capturedCrossSso=typeof window==='undefined'?null:captureCrossSso(window);
