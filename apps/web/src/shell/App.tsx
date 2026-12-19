import { isValidElement, useEffect, useState } from 'react';
import { modules, type ModuleViewDescriptor } from '@winterwise/modules';
import { OverviewResponseSchema, type ApiClient, type ModuleDescriptor, type ModuleProps, type OverviewResponse } from '@winterwise/contracts';

export const moduleList = modules;
export function resolveRoute(hash: string, descriptors: ModuleDescriptor[]) {
  return descriptors.find(item => '#/' + item.id === hash)?.id ?? 'overview';
}

// H currently returns a semantic view. Render its text fields, never the supplied HTML.
function ModuleHost({ descriptor, data }: {descriptor:ModuleDescriptor; data:ModuleProps}) {
  const output = descriptor.Component(data);
  if (isValidElement(output)) return output;
  const view = output as ModuleViewDescriptor | undefined;
  if (!view?.metrics) return <p>This module is unavailable.</p>;
  const a = view.accessibility;
  return <section role={a.role} aria-label={a.ariaLabel} aria-live={a.ariaLive}>
    <p>{view.estimateLabel}</p>
    <dl>{view.metrics.map((m,i) => <div key={i}><dt>{m.label}</dt><dd>{m.value} {m.note && <small>{m.note}</small>}</dd></div>)}</dl>
    {view.warnings.map((warning,i) => <p key={i}>{warning}</p>)}
  </section>;
}

type Props = {api:ApiClient; now?:()=>number; descriptors?:ModuleDescriptor[]; mock?:boolean};
export function App({api, now=Date.now, descriptors=moduleList, mock=false}: Props) {
  const [hash,setHash] = useState(location.hash);
  const [overview,setOverview] = useState<OverviewResponse>();
  const [failed,setFailed] = useState(false);
  const [attempt,retry] = useState(0);
  const [online,setOnline] = useState(navigator.onLine);
  const page = resolveRoute(hash, descriptors);
  const current = descriptors.find(d=>d.id===page);
  useEffect(()=>{
    const change=()=>setHash(location.hash);
    const network=()=>setOnline(navigator.onLine);
    window.addEventListener('hashchange',change);
    window.addEventListener('online',network);
    window.addEventListener('offline',network);
    return ()=>{
      window.removeEventListener('hashchange',change);
      window.removeEventListener('online',network);
      window.removeEventListener('offline',network);
    };
  },[]);
  useEffect(()=>{
    let active = true;
    setFailed(false);
    void api.getOverview().then(value=>OverviewResponseSchema.parse(value))
      .then(value=>{if(active)setOverview(value);})
      .catch(()=>{if(active)setFailed(true);});
    return ()=>{active=false;};
  },[api,attempt,online]);

  const trip=overview?.resolvedTrip;
  const weather=overview?.weather;
  return <>
    <header><strong>WinterWise</strong> {mock && <small>· Synthetic data</small>}</header>
    <nav aria-label="Main">{[{id:'overview',title:'Overview'},...descriptors].map(item=>
      <a key={item.id} href={'#/'+item.id} aria-current={page===item.id?'page':undefined}>{item.title}</a>)}</nav>
    <main>
      <h1>{current?.title ?? 'Overview'}</h1>
      {!online && <p role="status">Offline. Live information is unavailable.</p>}
      {failed ? <p role="alert">Unable to refresh. <button onClick={()=>retry(n=>n+1)}>Try again</button></p>
        : !overview && <p role="status">Loading trip…</p>}
      {overview && (!trip ? <p>Select a trip to get started.</p>
        : !current ? <h2>{trip.name}</h2>
        : !weather ? <p>Weather unavailable.</p>
        : <ModuleHost key={current.id} descriptor={current} data={{trip,weather,plan:overview.plan??undefined,api,now}} />)}
    </main>
  </>;
}
