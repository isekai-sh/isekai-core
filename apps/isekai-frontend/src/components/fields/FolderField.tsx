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

import { GallerySelector } from '@/components/GallerySelector';
import { Button } from '@/components/ui/button';

interface FolderFieldProps {
  /** Ids of folders on DeviantArt */
  value: string[];
  onChange(value: string[]): void;
}

export function FolderField({ value, onChange }: FolderFieldProps) {
  return (
    <GallerySelector
      // The picker copies the value when it is created
      key={value.join()}
      selectedGalleryIds={value}
      onSelect={onChange}
      triggerButton={
        <Button type="button" variant="outline">
          {value.length === 0
            ? 'Choose folders'
            : value.length === 1
              ? '1 folder'
              : `${value.length} folders`}
        </Button>
      }
    />
  );
}
