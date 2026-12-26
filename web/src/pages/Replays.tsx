import { replays as msg } from '../i18n/replays';
import { ReplayLab } from '@desktop/ReplayLab';
import { IN_DESKTOP } from '../lib/desktop';

export function Replays() {
  if (!IN_DESKTOP) {
    return (
      <div className="page">
        <div className="wrap">
          <h1>Replays (Beta)</h1>
          <p className="fine">{msg.desktopOnly}</p>
        </div>
      </div>
    );
  }
  return <ReplayLab />;
}
