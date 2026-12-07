export type CrossSsoOptions={system:string;peer:string;environment:string;origin:string;peerOrigin:string;incomingToken:string;outgoingToken:string;store:any;enabled:()=>boolean|Promise<boolean>;authenticate:(request:any)=>Promise<{id:string}|null>;stillActive:(id:string)=>Promise<boolean>;createSession:(id:string)=>Promise<unknown>;fetcher?:typeof fetch};
export function createCrossSsoHandler(options:CrossSsoOptions):(req:any,res:any,next?:()=>void)=>Promise<void>;
export function safeSsoPath(value:unknown):string;
export function trustedOrigin(value:string,environment:string):string;
