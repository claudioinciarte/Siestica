import { describe, it, expect } from 'vitest';
import { cloudAck, cloudScope, type CloudRecord } from '@/data/cloudStore';
import { buildSyncCommand, createInitialCanonicalState } from '../syncEngine';
import { sleepSummary } from '../statistics';
import type { SleepEvent } from '../types';
const cmd = buildSyncCommand({actorId:'caregiver-a',childId:'child-luna',action:'finish_nap',atIso:'2027-01-15T10:00:00+01:00'});
const record: CloudRecord = {scope:cloudScope('a','h'),base:createInitialCanonicalState(),activeChildId:'child-luna',queue:[cmd],issues:{},conflicts:{}};
describe('cola remota',()=>{
 it('separa cuentas y hogares',()=>{expect(cloudScope('a','h')).not.toBe(cloudScope('b','h'));expect(cloudScope('a','h')).not.toBe(cloudScope('a','i'));});
 it('solo retira la operación confirmada',()=>{expect(cloudAck(record,cmd,{status:'APPLIED'}).queue).toEqual([]);expect(record.queue).toHaveLength(1);});
 it('conserva operación rechazada y motivo',()=>{const r=cloudAck(record,cmd,{status:'INVALID_INTERVAL',error:'intervalo'});expect(r.queue).toHaveLength(1);expect(r.issues[cmd.commandId].error).toBe('intervalo');});
 it('conserva conflicto explícito de fin',()=>{const r=cloudAck(record,cmd,{status:'VERSION_CONFLICT',event_id:'x',current_version:2,current_ended_at:'2027-01-15T09:59:00+01:00'});expect(r.queue).toHaveLength(1);expect(r.conflicts['child-luna']).toHaveLength(2);});
});
describe('estadísticas',()=>{
 const mk=(kind:SleepEvent['kind'],day:string,start:string,end=start):SleepEvent=>({id:kind+day,childId:'child-luna',kind,startedAt:`${day}T${start}:00+01:00`,endedAt:`${day}T${end}:00+01:00`,localDate:day,timezone:'Europe/Madrid',pauses:[]});
 it('no usa huecos como cero y distingue noche estimada',()=>{const rows=[mk('WOKE_UP','2027-01-14','07:00'),mk('NAP','2027-01-14','10:00','11:00'),mk('BED_TIME','2027-01-14','20:00'),mk('WOKE_UP','2027-01-15','07:00')];const s=sleepSummary(rows,'2027-01-15',7,'Europe/Madrid');expect(s.completeDays).toBe(1);expect(s.napMean).toBe(3600);expect(s.nightMean).toBe(39600);expect(s.nightCount).toBe(1);});
 it('no inventa valores sin historial',()=>{const s=sleepSummary([],'2027-01-15',30,'Europe/Madrid');expect(s.napMean).toBeNull();expect(s.awakeMean).toBeNull();expect(s.completeDays).toBe(0);});
});
