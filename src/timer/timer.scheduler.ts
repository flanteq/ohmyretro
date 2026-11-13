import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { BoardsRepository } from '../boards/boards.repository';
import { BoardsGateway } from '../boards/boards.gateway';

@Injectable()
export class TimerScheduler {
  private readonly logger = new Logger(TimerScheduler.name);
  private checking = false;

  constructor(
    private readonly boards: BoardsRepository,
    private readonly gateway: BoardsGateway,
  ) {}

  @Interval(1000)
  async advanceExpiredTimers() {
    if (this.checking) return;
    this.checking = true;
    try {
      await this.gateway.advanceTimers();
    } catch (error) {
      this.logger.error('Could not advance expired timers', error);
    } finally {
      this.checking = false;
    }
  }
}
