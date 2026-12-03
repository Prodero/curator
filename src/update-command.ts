import {createInterface} from 'node:readline/promises';
import {runNpmUpdate,NpmUpdateError,type UpdateOptions,type UpdateDependencies} from './core/npm-update.js';
const help=`Usage: prodero update [exact-version] [--yes]
       prodero update --dev BRANCH [--commit SHA] [--yes]
       prodero update --stable [exact-version] [--yes]

Finish work and close Codex and Claude before updating. The terminal waits for
npm and verifies the installed CLI; reopen your applications and reconnect afterward.
Only an ordinary same-user global npm installation with Node 22.14–22.x/npm 10.9.x
is supported. Install scripts are disabled. Owned host integrations for this installation are
refreshed when supported; project settings and runtime selections are preserved.

Without a target, check the channel of this installation. --dev selects a GitHub
branch and its latest successful push build (requires gh login and unzip).
--stable selects public npm. For non-interactive updates pin a stable version
or a full dev commit and pass --yes. Restart your hosts after installation.`;
/** Closing stdin or Ctrl-C at the maintenance prompt is a refusal. */
export function terminalConfirmation(question:string,input:NodeJS.ReadableStream=process.stdin,output:NodeJS.WritableStream=process.stdout):Promise<boolean>{
 const terminal=createInterface({input,output});
 return new Promise(resolve=>{let done=false;const finish=(answer:boolean)=>{if(done)return;done=true;terminal.close();resolve(answer);};terminal.once('close',()=>finish(false));terminal.once('SIGINT',()=>finish(false));terminal.question(question).then(answer=>finish(/^y(?:es)?$/i.test(answer.trim())),()=>finish(false));});
}
export async function updateCommand(args:string[],dependencies:UpdateDependencies={}):Promise<number>{
 if(args.length===1&&['--help','-h'].includes(args[0])){(dependencies.write??console.log)(help);return 0;}
 const options:UpdateOptions={};
 for(let i=0;i<args.length;i++){
   const arg=args[i];
   if(arg==='--yes' && !options.yes) options.yes=true;
   else if(arg==='--stable' && !options.stableChannel) options.stableChannel=true;
   else if(arg==='--dev' && options.devBranch===undefined && args[i+1] && !args[i+1].startsWith('-')) options.devBranch=args[++i];
   else if(arg==='--commit' && options.commit===undefined && args[i+1] && !args[i+1].startsWith('-')) options.commit=args[++i];
   else if(!arg.startsWith('-') && options.targetVersion===undefined) options.targetVersion=arg;
   else throw new NpmUpdateError('NPM_UPDATE_ARGUMENT','Use prodero update --help for channel and version options.');
 }
 const write=dependencies.write??console.log;
 const confirm=dependencies.confirm??terminalConfirmation;
 try{const result=await runNpmUpdate(options,{...dependencies,write,confirm,interactive:dependencies.interactive??Boolean(process.stdin.isTTY&&process.stdout.isTTY)});write(result.message);return result.exitCode;}
 catch(error){if(error instanceof NpmUpdateError){write(`${error.code}: ${error.message}`);return error.exitCode;}write('NPM_UPDATE_FAILED: Cannot complete or verify this update. Inspect this npm installation before retrying.');return 1;}
}
