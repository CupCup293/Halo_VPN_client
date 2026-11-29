import type { RouteObservation } from '../api';

export function routeLabel(route?: RouteObservation) {
  if (route?.kind === 'adapter') return route.adapter || 'Привязанный адаптер';
  if (route?.kind === 'vpn') return route.outbound || 'VPN';
  if (route?.kind === 'direct') return 'Напрямую';
  if (route?.kind === 'block') return 'Заблокировано';
  return 'Не определён';
}

export function RouteDetails({ route }: { route: RouteObservation }) {
  return (
    <div className="col">
      <b>Маршрут ядра · {routeLabel(route)}</b>
      <span className="muted">Обнаружено в {new Date(route.observedAt).toLocaleTimeString()}</span>
      {route.rule && <span>Сработавшее правило · {route.rule} {route.rulePayload}</span>}
    </div>
  );
}
