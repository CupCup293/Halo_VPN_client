import type { GeoDiagnostic, UpdateDiagnostic } from './api';

const STAGES = {
  revision: 'Получение версии геобаз',
  geoip: 'Получение контрольной суммы GeoIP',
  geosite: 'Получение контрольной суммы GeoSite',
};

const REASONS = {
  'rate-limit': 'GitHub ограничил частоту запросов',
  denied: 'GitHub отказал в доступе; причина не указана в ответе',
  http: 'Сервер вернул ошибку',
  timeout: 'Запрос не успел завершиться',
  network: 'Не удалось установить соединение',
  invalid: 'Ответ не соответствует формату манифеста',
};

const dateTime = (value: number) => new Date(value).toLocaleString('ru-RU', { hour12: false });

export function geoDiagnosticReport(detail: GeoDiagnostic, appVersion: string, bundleVersion?: string | null) {
  const host = ['api.github.com', 'raw.githubusercontent.com'].includes(detail.host) ? detail.host : 'не указан';
  const code = detail.code && /^(?:net::)?ERR_[A-Z0-9_]{1,70}$/.test(detail.code) ? detail.code : undefined;
  return [
    `Halo VPN ${appVersion} · Проверка геобаз`,
    `Шаг: ${STAGES[detail.stage]}`,
    `Сервер: ${host}`,
    `Время: ${dateTime(detail.checkedAt)}`,
    `Причина: ${REASONS[detail.reason]}`,
    Number.isInteger(detail.status) ? `HTTP: ${detail.status}` : '',
    code ? `Код сети: ${code}` : '',
    Number.isInteger(detail.remaining) ? `Остаток запросов GitHub: ${detail.remaining}` : '',
    typeof detail.retryAt === 'number' ? `Следующая попытка после: ${dateTime(detail.retryAt)}` : '',
    bundleVersion && /^[a-f0-9]{40}$/i.test(bundleVersion) ? `Установленный комплект: ${bundleVersion}` : '',
  ].filter(Boolean).join('\n');
}

const UPDATE_STAGES = {
  check: 'Проверка доступной версии',
  checksum: 'Получение контрольной суммы',
  download: 'Скачивание установщика',
  verify: 'Проверка установщика',
  file: 'Сохранение установщика',
  launch: 'Запуск установщика',
};

export function updateDiagnosticReport(detail: UpdateDiagnostic, appVersion: string) {
  const code = /^(?:net::)?[A-Z][A-Z0-9_]{0,79}$/.test(detail.code) ? detail.code : 'UNKNOWN';
  return [
    `Halo VPN ${appVersion} · Обновление приложения`,
    `Шаг: ${UPDATE_STAGES[detail.phase]}`,
    `Код: ${code}`,
    Number.isInteger(detail.httpStatus) ? `HTTP: ${detail.httpStatus}` : '',
  ].filter(Boolean).join('\n');
}
