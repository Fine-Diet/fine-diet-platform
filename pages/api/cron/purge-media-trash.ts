import { createHash, timingSafeEqual } from 'node:crypto';
import type { NextApiRequest,NextApiResponse } from 'next';
import { purgeExpired } from '@/lib/assets/trash';

export default async function handler(req:NextApiRequest,res:NextApiResponse){
  res.setHeader('Cache-Control','no-store');
  if(req.method!=='GET'&&req.method!=='POST')return res.status(405).json({success:false});
  const secret=process.env.CRON_SECRET;
  if(!secret||typeof req.headers.authorization!=='string'||
    !timingSafeEqual(createHash('sha256').update(req.headers.authorization).digest(),createHash('sha256').update('Bearer '+secret).digest()))
    return res.status(401).json({success:false});
  try{
    const totals=await purgeExpired();
    return res.status(totals.failed?503:200).json({success:!totals.failed,totals});
  }catch{return res.status(503).json({success:false,error:'Trash cleanup unavailable'})}
}
