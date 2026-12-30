import { classifyEatingTypology, eatingTypologyScoringAdapter } from '../eatingTypologyAdapter';
import { getEatingTypologyInternalFixtureConfig } from '@/lib/assessments/internal/eatingTypologyFixture';

const config = getEatingTypologyInternalFixtureConfig();
const answerValues = (values: number[]) => Object.fromEntries(values.map((value,i)=>[`et-q${i+1}`,value]));
const scores = (values: number[]) => classifyEatingTypology(answerValues(values));
const answerList=(values:number[])=>values.map((v,i)=>({questionId:`et-q${i+1}`,optionId:`et-q${i+1}-opt-${v}`}));

describe('Eating Typology factory V1',()=>{
  it('has 12 questions with 4 distinct valid options (0-3) each',()=>{
    expect(config.questions).toHaveLength(12);
    expect(config.questions.every(q=>q.options.map(o=>o.value).join(',')==='0,1,2,3')).toBe(true);
  });
  it('separates result from preference questions',()=>{
    const a=scores([3,1,0,0,1,3,1,0,0,1,0,0]);
    const b=scores([3,1,0,0,1,3,1,0,0,1,3,3]);
    expect(a.primaryAvatar).toBe('rhythm-keeper');
    expect(a.primaryAvatar).toBe(b.primaryAvatar);
  });
  it('detects mixed, no-clear-pattern and each single profile',()=>{
    expect(scores(Array(12).fill(0)).primaryAvatar).toBe('no-clear-pattern');
    expect(scores(Array(12).fill(3)).primaryAvatar).toBe('mixed-tendencies');
    const pairs=[[0,5,'rhythm-keeper'],[1,6,'improviser'],[2,7,'catch-up-eater'],[3,8,'favorites-eater'],[4,9,'intentional-eater']] as const;
    for(const [a,b,id] of pairs){
      const v=Array(12).fill(0);
      v[a]=3;v[b]=3;
      expect(scores(v).primaryAvatar).toBe(id);
    }
  });
  it('does not call one unusually frequent day evidence a recurring two-item tendency',()=>{
    const v=Array(12).fill(0);v[0]=3;v[5]=0;
    expect(scores(v).primaryAvatar).toBe('no-clear-pattern');
  });
  it('fails closed on duplicate, missing and invalid selections',async()=>{
    const valid=Array(12).fill(2);
    const score=async(values:typeof valid,answers=answerList(values))=>eatingTypologyScoringAdapter.score({assessmentType:'eating-typology',assessmentVersion:1,config,answers});
    await expect(score(valid)).resolves.toMatchObject({primaryAvatar:'mixed-tendencies'});
    await expect(score(valid,answerList(valid).slice(1))).rejects.toThrow();
    await expect(score(valid,answerList(valid).map((a,i)=>i===0?{...a,optionId:'bogus'}:a))).rejects.toThrow();
    await expect(score(valid,[answerList(valid)[0],...answerList(valid).slice(0,11)])).rejects.toThrow();
  });
});
