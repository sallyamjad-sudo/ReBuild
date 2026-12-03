
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/authenticated-request.js';
import { MaterialCategoriesService } from './material-categories.service.js';

@Controller('material-categories')
export class MaterialCategoriesController {
  constructor(
    private readonly categoriesService: MaterialCategoriesService,
  ) {}

  @Post()
  create(
    @Body() body: Parameters<MaterialCategoriesService['create']>[0],
    @Req() req: AuthenticatedRequest,
  ) {
    return this.categoriesService.create(body, req.user.id);
  }

  @Get()
  findAll() {
    return this.categoriesService.findAll();
  }

  @Get('attributes')
  attributes() {
    return this.categoriesService.attributes();
  }

  @Post('attributes')
  createAttribute(@Body() body: unknown, @Req() req: AuthenticatedRequest) {
    return this.categoriesService.createAttribute(body, req.user.id);
  }

  @Put(':id/attributes')
  assignAttribute(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.categoriesService.assignAttribute(id, body, req.user.id);
  }

  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.categoriesService.findOne(id);
  }

  @Patch(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: Parameters<MaterialCategoriesService['update']>[1],
    @Req() req: AuthenticatedRequest,
  ) {
    return this.categoriesService.update(id, body, req.user.id);
  }

  @Delete(':id')
  remove(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthenticatedRequest) {
    return this.categoriesService.remove(id, req.user.id);
  }
}
