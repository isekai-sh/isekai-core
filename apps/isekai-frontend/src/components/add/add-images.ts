/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import { create } from 'zustand';
import { chooseFiles } from './upload-queue';

interface AddImages {
  isOpen: boolean;
  /** With files, for example those that were dropped, these are chosen right away. */
  open(files?: File[]): void;
  close(): void;
}

/** Opens the Add images window from anywhere. AddImagesHost shows it. */
export const useAddImages = create<AddImages>((set) => ({
  isOpen: false,
  open: (files = []) => {
    chooseFiles(files);
    set({ isOpen: true });
  },
  close: () => set({ isOpen: false }),
}));
