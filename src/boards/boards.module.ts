import { SeriesController } from './series/controller';
import { BoardTrashController } from './trash/board-trash.controller';
import { BoardTrashRepository } from './trash/board-trash.repository';
import { BoardTrashService } from './trash/board-trash.service';
import { SeriesService } from './series/service';
import { SeriesRepository } from './series/repository';
import { AvatarUploadInterceptor } from '../users/avatar-upload.interceptor';
import { SecurityModule } from '../auth/security.module';
import { WsRateInterceptor } from '../auth/ws-rate.interceptor';
import { AvatarGuard } from '../users/users.controller';
import { BoardsController } from './boards.controller';
import { BoardsGateway } from './boards.gateway';
import { BoardsRepository } from './boards.repository';
import { BoardsService } from './boards.service';
import { CardsRepository } from '../cards/cards.repository';
import { CardsService } from '../cards/cards.service';
import { ColumnsRepository } from '../columns/columns.repository';
import { CommentsRepository } from '../comments/comments.repository';
import { CommentsService } from 'src/comments/comments.service';
import { Module } from '@nestjs/common';
import { TimerRepository } from '../timer/timer.repository';
import { TimerScheduler } from '../timer/timer.scheduler';
import { UsersRepository } from 'src/users/users.repository';
import { UsersController } from 'src/users/users.controller';
import { AuthService } from 'src/auth/auth.service';
import { PermissionService } from '../permissions/permissions.service';
import { IcebreakerService } from 'src/icebreaker/icebreaker.service';
import { I18nService } from 'src/i18n/i18n.service';
import { BoardCoordinator } from './board-coordinator';
import { CommandReceiptsRepository } from './command-receipts.repository';
import { ExportController } from './export/export.controller';
import { ExportRepository } from './export/export.repository';
import { ExportService } from './export/export.service';
import { ActionItemsRepository } from '../action-items/repository';
import { ActionItemsService } from '../action-items/service';
import { ActionItemsController } from '../action-items/controller';

@Module({
  imports: [SecurityModule],
  controllers: [
    BoardTrashController,
    BoardsController,
    SeriesController,
    UsersController,
    ExportController,
    ActionItemsController,
  ],
  providers: [
    BoardTrashRepository,
    BoardTrashService,
    SeriesService,
    SeriesRepository,
    ActionItemsRepository,
    ActionItemsService,
    ExportRepository,
    ExportService,
    WsRateInterceptor,
    AvatarGuard,
    AvatarUploadInterceptor,
    BoardCoordinator,
    CommandReceiptsRepository,
    BoardsGateway,
    BoardsRepository,
    BoardsService,
    CardsRepository,
    CardsService,
    ColumnsRepository,
    CommentsRepository,
    CommentsService,
    TimerRepository,
    TimerScheduler,
    UsersRepository,
    AuthService,
    PermissionService,
    IcebreakerService,
    I18nService,
  ],
  exports: [BoardsService, BoardsGateway],
})
export class BoardsModule {}
