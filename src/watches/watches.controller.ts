import {
  Body,
  Controller,
  DefaultValuePipe,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CreateWatchDto, UpdateWatchDto } from './dto/watch.dto';
import { WatchesService } from './watches.service';

@Controller('watches')
export class WatchesController {
  constructor(private readonly watches: WatchesService) {}

  @Post()
  create(@Body() dto: CreateWatchDto) {
    return this.watches.create(dto);
  }

  @Get()
  findAll() {
    return this.watches.findAll();
  }

  /** Para o painel: último preço, melhor cupom e distância do alvo de cada item. */
  @Get('summary')
  summary() {
    return this.watches.summary();
  }

  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.watches.findOne(id);
  }

  @Patch(':id')
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateWatchDto) {
    return this.watches.update(id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.watches.remove(id);
  }

  @Get(':id/history')
  history(
    @Param('id', ParseIntPipe) id: number,
    @Query('days', new DefaultValuePipe(30), ParseIntPipe) days: number,
  ) {
    return this.watches.history(id, days);
  }

  @Get(':id/alerts')
  alerts(@Param('id', ParseIntPipe) id: number) {
    return this.watches.alerts(id);
  }
}
