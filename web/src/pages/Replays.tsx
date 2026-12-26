import { ReplayLab } from '@desktop/ReplayLab';
import { IN_DESKTOP } from '../lib/desktop';

export function Replays() {
  if (!IN_DESKTOP) {
    return (
      <div className="page">
        <div className="wrap">
          <h1>Replays (Beta)</h1>
          <p className="fine">O laboratório de replays funciona apenas dentro do app desktop do Jukejoint.</p>
        </div>
      </div>
    );
  }
  return <ReplayLab />;
}
