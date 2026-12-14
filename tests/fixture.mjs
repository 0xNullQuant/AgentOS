import {randomUUID} from 'node:crypto'
import {writeFileSync, readFileSync} from 'node:fs'
let input=''
for await (const chunk of process.stdin)input+=chunk
const emit=value=>console.log(JSON.stringify(value))
const args=process.argv.slice(2),resume=args.indexOf('resume')
const id=resume<0?randomUUID():args[resume+1]
emit({type:'thread.started',thread_id:id})
console.error('fixture diagnostic (not an event)')
if(input==='wait')setInterval(()=>{},1000)
else if(input==='quota')emit({type:'turn.failed',error:{message:'usage_limit_reached'}})
else if(input==='invalid')console.log('{bad json')
else if(input==='exit')process.exit(3)
else if(input!=='empty'){
  let text=input
  if(input.startsWith('MARK ')){
    text=input.split(' ')[1];writeFileSync('marker.txt',text)
    await new Promise(resolve=>setTimeout(resolve,150))
  }
  if(resume>=0)text=readFileSync('marker.txt','utf8')
  emit({type:'item.completed',item:{type:'agent_message',text}})
  process.stdout.write(JSON.stringify({type:'turn.completed',usage:input==='unknown'?null:{input_tokens:9,output_tokens:1}}))
}
