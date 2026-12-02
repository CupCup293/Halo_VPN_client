<p align="center">
  <img src="build/icon.png" width="104" alt="Логотип Halo VPN">
</p>

<h1 align="center">Halo VPN</h1>

<p align="center">Клиент для Windows и Linux на базе mihomo.<br>Выбирайте, какие сайты и приложения идут через VPN, а какие подключаются напрямую.</p>

<p align="center">
  <a href="https://github.com/CupCup293/Halo_VPN_client/releases/latest"><strong>Скачать Halo VPN</strong></a>
  · <a href="#возможности">Возможности</a>
  · <a href="#установка">Установка</a>
  · <a href="#интерфейс">Интерфейс</a>
</p>

<p align="center">
  <img src="screens/overview.webp" width="920" alt="Главный экран Halo VPN с выбором сервера и режима маршрутизации">
</p>

## Установка

Выберите пакет в разделе [Releases](https://github.com/CupCup293/Halo_VPN_client/releases/latest).

| Платформа | Пакет | Первый запуск |
|---|---|---|
| **Windows x64** | `Halo-Setup-<версия>.exe` | Установите Halo. Геобазы будут загружены при первом подключении. |
| **Windows x64, офлайн** | `Halo-Setup-<версия>-Offline.exe` | Установите Halo без загрузки геобаз. Они входят в пакет. |
| **Linux x64** | `.AppImage` или `.tar.gz` | Разрешите запуск AppImage или распакуйте архив. Оба пакета содержат ядро и геобазы. |

Для подключения нужна подписка или конфигурация вашего VPN-сервера. Halo принимает Clash YAML, sing-box JSON и списки ссылок VLESS, VMess, Trojan, Shadowsocks, Hysteria2 и TUIC. Для выхода на VPN-сервер нужен интернет, в том числе при установке офлайн-пакета.

1. Добавьте подписку на экране **Подписки**.
2. Оставьте автоматический выбор или выберите сервер на экране **Серверы**.
3. Нажмите **Подключить**. Для правил по приложениям в Windows включите **TUN** в настройках сети. Служба Halo позволяет запускать TUN без повторного запуска всего приложения с правами администратора.

## Возможности

| | |
|---|---|
| **Выбор трафика** | Пускайте через VPN только выбранные категории сайтов, весь трафик кроме российских сайтов или весь трафик. |
| **Маршрут для приложения** | В Windows с TUN можно оставить основное подключение, выбрать конкретный сервер или выбрать страну. Halo проверяет страну по выходному IP сервера. |
| **Автоматический выбор и резерв** | Halo проверяет узлы из ваших подписок и переключает новые соединения на рабочий резерв при сбое основного сервера. |
| **Защита приложений** | Windows Kill Switch блокирует прямой выход выбранных приложений через брандмауэр. Защищённое приложение должно использовать локальный HTTP или SOCKS5-прокси Halo на `127.0.0.1:17893`. Этот режим использует основной VPN-выход. |
| **Восстановление и геобазы** | При неожиданной остановке ядра Halo пытается восстановить подключение. GeoIP и GeoSite проверяются и устанавливаются одним комплектом. Предыдущий рабочий комплект сохраняется. |

## Интерфейс

Скриншоты сделаны в Halo VPN с демонстрационными подписками.

| Серверы | Приложения |
|---|---|
| <img src="screens/server-list.webp" width="460" alt="Список серверов с режимом автоматического выбора и задержкой"> | <img src="screens/app-routing.webp" width="460" alt="Правила маршрутизации приложений в Halo VPN"> |

<details>
  <summary>Настройки приложения</summary>
  <br>
  <img src="screens/preferences.webp" width="920" alt="Экран настроек Halo VPN">
</details>

## Разработка

Halo использует Electron, React и TypeScript. Служба Windows написана на C#, а VPN-ядро [mihomo](https://github.com/MetaCubeX/mihomo) — на Go.

```bash
npm ci
npm run dev
npm test
```

Для офлайн-пакета Windows используйте `npm run dist:offline`, для стандартного — `npm run dist`, для Linux — `npm run dist:linux`. Для установки геобаз при сборке используется закреплённая ревизия [runetfreedom](https://github.com/runetfreedom/russia-v2ray-rules-dat).

<p align="center">
  <a href="https://github.com/CupCup293/Halo_VPN_client/issues">Сообщить о проблеме</a>
  · <a href="https://github.com/CupCup293/Halo_VPN_client/releases/latest">Пакеты и контрольные суммы</a>
</p>
