import { ThinkingMarkdown } from '../chat/markdown';
import './plan-review.css';

export function PlanReview({ detail }: { detail: string }) {
  return <div className="plan-review-content" tabIndex={0}><ThinkingMarkdown text={detail} /></div>;
}
