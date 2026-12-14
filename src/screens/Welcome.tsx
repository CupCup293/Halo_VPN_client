import { Icon } from '../components/ui';

export function Welcome({ onClose, onAdd }: {
  onClose: () => void;
  onAdd: () => void;
}) {
  return (
    <main className="welcome page-in">
      <section>
        <div className="welcome-orbit" aria-hidden="true">
          <svg viewBox="0 0 280 160" fill="none">
            <defs>
              <linearGradient id="orbit" x1="0%" y1="0%" x2="95%" y2="100%">
                <stop stopColor="#c2d5ff" /><stop offset="1" stopColor="#5164fa" />
              </linearGradient>
            </defs>
            <circle className="orbit-dashes" cx="140" cy="80" r="73" stroke="#758fff" strokeOpacity=".22" strokeDasharray="2 6" />
            <circle cx="140" cy="80" r="57" fill="#22294b" stroke="#445798" />
            <ellipse cx="140" cy="80" rx="118" ry="27" transform="rotate(-20 140 80)" stroke="url(#orbit)" strokeWidth="2" />
            <g transform="rotate(-20 140 80)">
              <circle className="orbit-light" r="5" fill="#d0d9ff" />
              <circle className="orbit-light opposite" r="3" fill="#96aaff" />
            </g>
            <circle cx="140" cy="80" r="47" fill="#1c2140" stroke="url(#orbit)" strokeWidth="3" />
            <path d="M140 53v25m-13-17a24 24 0 1 0 26 0" stroke="#bdcbff" strokeWidth="5" strokeLinecap="round" />
          </svg>
        </div>
        <h1>Добро пожаловать в <span>Halo VPN</span></h1>
        <p>Добавьте ссылку на подписку от вашего VPN-провайдера. Halo загрузит список серверов, и вы сможете выбрать, через какой из них подключиться.</p>
        <div className="welcome-actions">
          <button className="btn btn-accent" onClick={onAdd}><Icon name="link" />Добавить подписку</button>
        </div>
        <small>Добавить ссылку позже можно в разделе «Подписки».</small>
      </section>
      <button className="welcome-skip" onClick={onClose}>Пропустить</button>
    </main>
  );
}
