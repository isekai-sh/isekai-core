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

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, DollarSign, Pencil, Trash2 } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { templates } from '@/lib/api/saved';
import { pricePresets } from '@/lib/api/sales';
import { ErrorState } from '@/components/ErrorState';
import { useToast } from '@/hooks/use-toast';
import type { PricePreset, CreatePricePresetRequest } from '@/lib/api/sales';

function formatPrice(cents: number, currency: string): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: currency,
  }).format(cents / 100);
}

/** Keeps what is typed as it is and formats it when the field is left. */
function PriceInput({
  id,
  cents,
  onChange,
}: {
  id: string;
  cents: number;
  onChange: (cents: number) => void;
}) {
  const [text, setText] = useState(() => (cents / 100).toFixed(2));

  return (
    <div className="relative">
      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">$</span>
      <Input
        id={id}
        type="number"
        min="1"
        max="10000"
        step="0.01"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          onChange(Math.round(parseFloat(e.target.value) * 100));
        }}
        onBlur={() => {
          const value = parseFloat(text);
          if (Number.isFinite(value)) setText(value.toFixed(2));
        }}
        className="pl-7"
        required
      />
    </div>
  );
}

export function SavedPrices() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [showPresetDialog, setShowPresetDialog] = useState(false);
  const [editingPreset, setEditingPreset] = useState<PricePreset | null>(null);
  const [deletePresetId, setDeletePresetId] = useState<string | null>(null);
  const [pricingMode, setPricingMode] = useState<'fixed' | 'range'>('fixed');
  const [presetFormData, setPresetFormData] = useState<CreatePricePresetRequest>({
    name: '',
    price: 5000,
    currency: 'USD',
    description: '',
    isDefault: false,
    sortOrder: 0,
  });

  const {
    data: presetsData,
    error,
    isLoading,
    refetch,
  } = useQuery({
    queryKey: ['pricePresets'],
    queryFn: async () => await pricePresets.list(),
  });

  const presetsList = presetsData?.presets || [];

  const createPresetMutation = useMutation({
    mutationFn: (data: CreatePricePresetRequest) => pricePresets.create(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['pricePresets'] });
      handleClosePresetDialog();
      toast({ title: 'Created', description: 'Price preset created successfully' });
    },
    onError: (error: any) => {
      toast({ title: 'Error', description: error.message });
    },
  });

  const updatePresetMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<PricePreset> }) =>
      pricePresets.update(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['pricePresets'] });
      handleClosePresetDialog();
      toast({ title: 'Updated', description: 'Price preset updated successfully' });
    },
    onError: (error: any) => {
      toast({ title: 'Error', description: error.message });
    },
  });

  const deletePresetMutation = useMutation({
    mutationFn: (id: string) => pricePresets.delete(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['pricePresets'] });
      setDeletePresetId(null);
      toast({ title: 'Deleted', description: 'Price preset deleted successfully' });
    },
    onError: (error: any) => {
      toast({ title: 'Error', description: error.message });
    },
  });

  const handleOpenCreatePreset = () => {
    setEditingPreset(null);
    setPricingMode('fixed');
    setPresetFormData({
      name: '',
      price: 5000,
      currency: 'USD',
      description: '',
      isDefault: false,
      sortOrder: 0,
    });
    setShowPresetDialog(true);
  };

  const handleOpenEditPreset = (preset: PricePreset) => {
    setEditingPreset(preset);
    if (preset.minPrice && preset.maxPrice) {
      setPricingMode('range');
      setPresetFormData({
        name: preset.name,
        minPrice: preset.minPrice,
        maxPrice: preset.maxPrice,
        currency: preset.currency,
        description: preset.description || '',
        isDefault: preset.isDefault,
        sortOrder: preset.sortOrder,
      });
    } else {
      setPricingMode('fixed');
      setPresetFormData({
        name: preset.name,
        price: preset.price,
        currency: preset.currency,
        description: preset.description || '',
        isDefault: preset.isDefault,
        sortOrder: preset.sortOrder,
      });
    }
    setShowPresetDialog(true);
  };

  const handleClosePresetDialog = () => {
    setShowPresetDialog(false);
    setEditingPreset(null);
  };

  const handleSubmitPreset = (e: React.FormEvent) => {
    e.preventDefault();

    const data = { ...presetFormData };
    if (pricingMode === 'fixed') {
      // null, because JSON drops undefined and the server would keep the old range
      data.minPrice = null;
      data.maxPrice = null;
    } else {
      data.price = undefined;
    }

    if (editingPreset) {
      updatePresetMutation.mutate({ id: editingPreset.id, data });
    } else {
      createPresetMutation.mutate(data);
    }
  };

  return (
    <>
      <Card className="h-full">
        <CardContent className="p-6">
          <div className="flex items-center justify-between mb-6">
            <div>
              <h2 className="text-lg font-semibold">Price Presets</h2>
              <p className="text-sm text-muted-foreground">Pricing templates for exclusive sales</p>
            </div>
            <Button onClick={handleOpenCreatePreset}>
              <Plus className="h-4 w-4 mr-2" />
              Create Preset
            </Button>
          </div>

          {isLoading ? (
            <div className="flex items-center justify-center py-12">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
            </div>
          ) : !presetsData ? (
            <ErrorState title="Price presets could not be loaded" error={error} onRetry={refetch} />
          ) : presetsList.length === 0 ? (
            <div className="text-center py-12 text-muted-foreground">
              <DollarSign className="w-12 h-12 mx-auto mb-4 opacity-50" />
              <p className="text-lg font-medium mb-2">No price presets yet</p>
              <p className="text-sm mb-4">Create price presets to use with exclusive sales</p>
            </div>
          ) : (
            <div className="space-y-2">
              {presetsList.map((preset) => (
                <div
                  key={preset.id}
                  className="flex items-center justify-between p-4 border rounded-lg hover:bg-muted/50 transition-colors"
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-1">
                      <h3 className="font-medium">{preset.name}</h3>
                      {preset.isDefault && (
                        <Badge variant="secondary" className="text-xs">
                          Default
                        </Badge>
                      )}
                    </div>
                    <div className="text-sm text-muted-foreground">
                      {preset.minPrice && preset.maxPrice ? (
                        <span>
                          {formatPrice(preset.minPrice, preset.currency)} -{' '}
                          {formatPrice(preset.maxPrice, preset.currency)}
                          <span className="text-xs ml-2">(Random)</span>
                        </span>
                      ) : (
                        <span className="text-lg font-semibold text-primary">
                          {formatPrice(preset.price, preset.currency)}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 ml-4">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8 w-8 p-0"
                      onClick={() => handleOpenEditPreset(preset)}
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8 w-8 p-0"
                      onClick={() => setDeletePresetId(preset.id)}
                      disabled={deletePresetMutation.isPending}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Price Preset Create/Edit Dialog */}
      <Dialog open={showPresetDialog} onOpenChange={setShowPresetDialog}>
        <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
          <form onSubmit={handleSubmitPreset}>
            <DialogHeader>
              <DialogTitle>{editingPreset ? 'Edit' : 'Create'} Price Preset</DialogTitle>
              <DialogDescription>
                {editingPreset
                  ? 'Update the preset details below'
                  : 'Create a reusable price template for exclusive sales'}
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-4 py-4">
              <div className="grid gap-2">
                <Label htmlFor="name">Name</Label>
                <Input
                  id="name"
                  value={presetFormData.name}
                  onChange={(e) => setPresetFormData({ ...presetFormData, name: e.target.value })}
                  placeholder="e.g., Standard, Premium"
                  required
                  maxLength={100}
                />
              </div>
              <div className="grid gap-2">
                <Label>Pricing Type</Label>
                <RadioGroup
                  value={pricingMode}
                  onValueChange={(v) => {
                    setPricingMode(v as 'fixed' | 'range');
                    if (v === 'fixed') {
                      setPresetFormData({
                        ...presetFormData,
                        price: 5000,
                        minPrice: undefined,
                        maxPrice: undefined,
                      });
                    } else {
                      setPresetFormData({
                        ...presetFormData,
                        price: undefined,
                        minPrice: 3000,
                        maxPrice: 10000,
                      });
                    }
                  }}
                >
                  <div className="flex items-center space-x-2">
                    <RadioGroupItem value="fixed" id="fixed" />
                    <Label htmlFor="fixed" className="font-normal cursor-pointer">
                      Fixed Price
                    </Label>
                  </div>
                  <div className="flex items-center space-x-2">
                    <RadioGroupItem value="range" id="range" />
                    <Label htmlFor="range" className="font-normal cursor-pointer">
                      Random Range
                    </Label>
                  </div>
                </RadioGroup>
              </div>

              {pricingMode === 'fixed' ? (
                <div className="grid gap-2">
                  <Label htmlFor="price">Price (USD)</Label>
                  <PriceInput
                    id="price"
                    cents={presetFormData.price ?? 5000}
                    onChange={(price) => setPresetFormData((data) => ({ ...data, price }))}
                  />
                  <p className="text-xs text-muted-foreground">Minimum $1, maximum $10,000</p>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-4">
                  <div className="grid gap-2">
                    <Label htmlFor="minPrice">Min Price (USD)</Label>
                    <PriceInput
                      id="minPrice"
                      cents={presetFormData.minPrice ?? 3000}
                      onChange={(minPrice) => setPresetFormData((data) => ({ ...data, minPrice }))}
                    />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="maxPrice">Max Price (USD)</Label>
                    <PriceInput
                      id="maxPrice"
                      cents={presetFormData.maxPrice ?? 10000}
                      onChange={(maxPrice) => setPresetFormData((data) => ({ ...data, maxPrice }))}
                    />
                  </div>
                  <p className="text-xs text-muted-foreground col-span-2">
                    A random price between min and max will be chosen
                  </p>
                </div>
              )}
              <div className="grid gap-2">
                <Label htmlFor="description">Description (Optional)</Label>
                <Textarea
                  id="description"
                  value={presetFormData.description}
                  onChange={(e) =>
                    setPresetFormData({
                      ...presetFormData,
                      description: e.target.value,
                    })
                  }
                  placeholder="Add notes about this pricing tier..."
                  rows={3}
                />
              </div>
              <div className="flex items-center space-x-2">
                <Checkbox
                  id="isDefault"
                  checked={presetFormData.isDefault}
                  onCheckedChange={(checked) =>
                    setPresetFormData({
                      ...presetFormData,
                      isDefault: !!checked,
                    })
                  }
                />
                <Label htmlFor="isDefault" className="text-sm font-normal cursor-pointer">
                  Set as default preset
                </Label>
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={handleClosePresetDialog}>
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={createPresetMutation.isPending || updatePresetMutation.isPending}
              >
                {editingPreset ? 'Update' : 'Create'} Preset
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete Price Preset Dialog */}
      <AlertDialog open={!!deletePresetId} onOpenChange={() => setDeletePresetId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Price Preset?</AlertDialogTitle>
            <AlertDialogDescription>
              This action cannot be undone. Past sales keep their price and preset name.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => deletePresetId && deletePresetMutation.mutate(deletePresetId)}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
