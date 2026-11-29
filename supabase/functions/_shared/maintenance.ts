import {db,verify} from './club.ts';

export const maintenanceError={error:'Ведутся тех. работы',maintenance:true};

export function isMaintenanceOwner(id:unknown):boolean{
 const owner=Deno.env.get('MINIAPP_OWNER_TELEGRAM_ID')?.trim();
 return typeof id==='number'&&Number.isSafeInteger(id)&&id>0&&String(id)===owner;
}

export function maintenanceBlocks(enabled:boolean,initData:unknown):boolean{
 if(!enabled)return false;
 try{return !isMaintenanceOwner(verify(initData,Deno.env.get('TELEGRAM_BOT_TOKEN')||''))}
 catch{return true}
}

export async function maintenanceEnabled(client:ReturnType<typeof db>):Promise<boolean>{
 const {data,error}=await client.from('club_settings').select('app_maintenance').eq('id',true).single();
 if(error)throw error;
 if(typeof data?.app_maintenance!=='boolean')throw Error('maintenance_setting_missing');
 return data.app_maintenance;
}
