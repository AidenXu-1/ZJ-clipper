import './ServiceLogo.css';

export type ServiceName = 'obsidian' | 'feishu';

/** Official, unmodified assets bundled locally for consistent offline rendering. */
export function ServiceLogo({ service, size = 20 }: { service: ServiceName; size?: number }) {
  return <img className="service-logo" data-service={service} src={`/brands/${service}.svg`} width={size} height={size} alt="" aria-hidden="true" draggable={false}/>;
}
