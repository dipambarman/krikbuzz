export type UserRole = 'fan' | 'admin';

export interface User {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export type ExtrasType = 'wide' | 'noball' | 'bye' | 'legbye' | null;

export interface BallRecord {
  seq: number;
  matchId: string;
  cycle: number;
  innings: number;
  over: number;
  ballInOver: number;
  batter: string;
  bowler: string;
  runsOffBat: number;
  extrasType: ExtrasType;
  extrasRuns: number;
  totalRuns: number;
  isWicket: boolean;
  wicketType: string | null;
  isLegal: boolean;
  commentary: string | null;
  createdAt: string;
}

export interface BatterStats {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  out: boolean;
  dismissal: string | null;
  strikeRate: number;
}

export interface BowlerStats {
  name: string;
  legalBalls: number;
  overs: string;
  runsConceded: number;
  wickets: number;
  economy: number;
}

export interface InningsSummary {
  innings: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  fours: number;
  sixes: number;
  extrasTotal: number;
  extrasBreakdown?: {
    wide: number;
    noball: number;
    bye: number;
    legbye: number;
  };
  batters: BatterStats[];
  bowlers: BowlerStats[];
  lastWicket: { batter: string; wicketType: string | null; over: string } | null;
}

export interface MatchSummary {
  id: string;
  teamA: string;
  teamB: string;
  status: 'live' | 'upcoming' | 'completed';
  currentInnings: number;
  currentCycle: number;
  oversPerInnings: number;
  currentOver: number;
  openPredictionTarget: { innings: number; over: number };
  latestSeq: number;
  target: number | null;
  innings: InningsSummary[];
  topScorer: { name: string; runs: number; balls: number; innings: number } | null;
  topBowler: { name: string; wickets: number; runsConceded: number; overs: string; innings: number } | null;
}

export type PredictionBucket = '0-5' | '6-10' | '11+';

export interface PredictionRecord {
  id: string;
  innings: number;
  over: number;
  bucket: PredictionBucket;
  points: number;
  locked: boolean;
  scored: boolean;
  createdAt: string;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  predictionsCount: number;
  exactHits: number;
}

export interface ChatMessage {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

export interface InningsSummaryRecord {
  matchId: string;
  cycle: number;
  innings: number;
  battingTeam: string;
  runs: number;
  wickets: number;
  overs: string;
  summary: string;
  highlights: [string, string, string];
  createdAt: string;
}

export type ConnectionStatus = 'live' | 'reconnecting' | 'offline';
