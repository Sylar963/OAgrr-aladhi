import { useTradeFollow } from '../hooks/queries';
import panelStyles from '../PaperTraderPanel.module.css';
import FollowedToSettlement from './FollowedToSettlement';

export default function TradeFollowSection({ tradeId, live }: { tradeId: string; live: boolean }) {
  const { data, isPending, isError } = useTradeFollow(tradeId, live);
  return (
    <div className={panelStyles.section}>
      {isPending ? (
        <div className={panelStyles.empty}>Loading the trade path…</div>
      ) : isError || !data ? (
        <div className={panelStyles.empty}>The trade path is unavailable right now.</div>
      ) : (
        <FollowedToSettlement follow={data} />
      )}
    </div>
  );
}
